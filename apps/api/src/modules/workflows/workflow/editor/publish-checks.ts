import {
  checkWorkflowDocument,
  ErrorCode,
  hasConditionFormulas,
  hasConditionRules,
  type ProcessCategory,
  type WorkflowDocument,
  type WorkflowMigration,
  type WorkflowStep,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import { DomainException } from '../../../../core/errors/domain-exception.js';
import type { UserProfileReader } from '../../../../core/ports/user-profile.port.js';
import type { CustomFieldRegistry } from '../../../custom-fields/ports/custom-field-registry.port.js';
import type { FieldBindingTargetReader } from '../../../projects/ports/field-binding-targets.port.js';
import type { RegistryReader } from '../../../registries/ports/registry-reader.port.js';
import { creationFactsOf } from './creation-facts.js';
import { customFieldFactsOf } from './custom-field-facts.js';
import { checkWorkflowFormulas, hasSlotFormulas } from './workflow-formula-checks.js';
import { conditionFactsOf } from './condition-facts.js';
import { checkWorkflowRegistries } from './publish-registry-checks.js';
import { publishRejectionMessage } from './publish-rejection.js';
import { ProcessTypesRepository } from '../../types/process-types.repository.js';
import { TaskTemplatesRepository } from '../../templates/task-templates.repository.js';
import type { LoadedWorkflow } from '../workflow.repository.js';
import { WorkflowRepository } from '../workflow.repository.js';

/**
 * Серверные проверки публикации (#378, security-чекпоинты ревью): uuid-элементы
 * документа принадлежат этому маршруту; ссылки переходов и цели переносов —
 * живые статусы документа (новые или существующие). Клиентскому `code` сервер
 * не верит — коды читаются только из БД.
 */
export function serverChecksOf(
  loaded: LoadedWorkflow,
  document: WorkflowDocument,
  migrations: readonly WorkflowMigration[],
): void {
  const stageIds = new Set(loaded.stages.map((s) => s.id));
  const docStageIds = new Set(document.stages.map((s) => s.id));
  const foreignStages = document.stages.filter(
    (s) => !s.id.startsWith('new:') && !stageIds.has(s.id),
  );
  if (foreignStages.length > 0) {
    throw new DomainException(ErrorCode.WORKFLOW_INVALID, 'Document references foreign stages');
  }
  const foreignTransitions = document.transitions.filter(
    (t) => !t.id.startsWith('new:') && !loaded.transitions.some((live) => live.id === t.id),
  );
  if (foreignTransitions.length > 0) {
    throw new DomainException(
      ErrorCode.WORKFLOW_INVALID,
      'Document references foreign transitions',
    );
  }
  for (const t of document.transitions) {
    if (t.fromStageId !== null && !docStageIds.has(t.fromStageId)) {
      throw new DomainException(
        ErrorCode.WORKFLOW_INVALID,
        'Transition source is not a stage of the document',
      );
    }
    if (!docStageIds.has(t.toStageId)) {
      throw new DomainException(
        ErrorCode.WORKFLOW_INVALID,
        'Transition target is not a stage of the document',
      );
    }
  }
  for (const m of migrations) {
    if (!stageIds.has(m.fromStageId)) {
      throw new DomainException(
        ErrorCode.WORKFLOW_INVALID,
        'Migration source is not a stage of this workflow',
      );
    }
    if (!docStageIds.has(m.toStageId)) {
      throw new DomainException(
        ErrorCode.WORKFLOW_INVALID,
        'Migration target is not a stage of the document',
      );
    }
  }
  // Действия (#633): uuid-действия — только свои; ссылка на статус — только
  // статус этого документа (кросс-маршрутная ссылка не должна дойти до БД).
  const foreignActions = (document.actions ?? []).filter(
    (a) => !a.id.startsWith('new:') && !loaded.actions.some((live) => live.id === a.id),
  );
  if (foreignActions.length > 0) {
    throw new DomainException(ErrorCode.WORKFLOW_INVALID, 'Document references foreign actions');
  }
  for (const action of document.actions ?? []) {
    if (action.stageId !== null && !docStageIds.has(action.stageId)) {
      throw new DomainException(
        ErrorCode.WORKFLOW_INVALID,
        'Action stage is not a stage of the document',
      );
    }
  }
}

/**
 * Проверка документа на публикации (#378, #431, #432, #632): схема, атрибуты
 * области, привязка к типу маршрута, живые сотрудники в пресетах формы
 * создания и формулы слотов (грамматика + типы движком). Ошибки запрещают
 * публикацию (`422 WORKFLOW_INVALID` с перечнем проблем), предупреждения —
 * нет. Вынесено из сервиса публикации: там остаётся порядок «замок → версия
 * → проверки → план → применение».
 */
export async function checkDocumentForPublish(
  deps: {
    registry: CustomFieldRegistry;
    profiles: UserProfileReader;
    /** Факты общей выборки (#635): живые типы/стадии/виды папок. */
    types: ProcessTypesRepository;
    workflows: WorkflowRepository;
    nodeKinds: FieldBindingTargetReader;
    /** Шаблоны задач (#436): живой ли шаблон шага «Создать задачи по шаблону». */
    templates: TaskTemplatesRepository;
    /** Реестры (#636): проверка, что реестры в шагах и правилах существуют и не в архиве. */
    registries?: RegistryReader;
  },
  ctx: {
    document: WorkflowDocument;
    category: ProcessCategory;
    typeId?: string;
    /** Все типы маршрута (#646): привязки проверяются пересечением. */
    typeIds?: readonly string[];
    /** У типа настроена серия номеров (#55): маршрут письма с
     *  `assign_number` без неё публиковать нельзя. */
    numberingConfigured?: boolean;
    tx: TransactionClient;
  },
): Promise<void> {
  const customFields = await customFieldFactsOf(
    deps.registry,
    ctx.tx,
    ctx.typeIds ?? ctx.typeId,
    ctx.category === 'project' ? 'project_type' : 'process_type',
  );
  // Цель «Присвоить номер» (#630): поле обязано быть у типа и быть счётчиком
  // с правилом серии. Без этих фактов проверка contracts — мёртвый код.
  const customFieldIds = customFields.inType ? [...customFields.inType] : undefined;
  const counterFieldIds = customFieldIds
    ? (await deps.registry.definitions({}, ctx.tx))
        .filter(
          (definition) =>
            customFieldIds.includes(definition.id) &&
            definition.type === 'counter' &&
            definition.numbering !== null,
        )
        .map((definition) => definition.id)
    : undefined;
  const creation = await creationFactsOf(
    deps.registry,
    deps.profiles,
    ctx.document.creation,
    ctx.tx,
  );
  // Живые сотрудники проверки документа: пресеты формы создания и владельцы
  // правил (#448) — уволенный владелец правила не публикуется.
  const activeUserIds = await activeUserIdsOf(creation.activeUserIds, ctx.document, deps, ctx.tx);
  // Факты общей выборки (#635): живые типы, стадии маршрутов типов, виды папок.
  const conditionFacts = hasConditionRules(ctx.document)
    ? await conditionFactsOf(
        { types: deps.types, workflows: deps.workflows, nodeKinds: deps.nodeKinds },
        ctx.document,
        ctx.tx,
      )
    : undefined;
  // Шаги (#634): цель «Перевести по кнопке» обязана быть живой кнопкой
  // опубликованного маршрута своего типа. Без таких шагов — без чтений.
  const stepTransitionFacts = await stepTransitionFactsOf(deps, ctx.document, ctx.tx);
  // Шаблоны задач (#436): шаг «Создать задачи по шаблону» публикуется только
  // с живым шаблоном — удалённый или архивный ловится здесь, а не на нажатии.
  const stepTemplateFacts = await stepTemplateFactsOf(deps, ctx.document, ctx.tx);
  const problems = checkWorkflowDocument(ctx.document, {
    customFields,
    category: ctx.category,
    definitions: creation.definitions,
    activeUserIds,
    // Проект — plain UUID без FK: значение сохраняется и до модуля #52,
    // окно показывает подсказку «недоступно» (веб, projectsAvailable).
    projectsAvailable: true,
    numberingConfigured: ctx.numberingConfigured ?? true,
    ...(customFieldIds ? { customFieldIds } : {}),
    ...(counterFieldIds ? { counterFieldIds } : {}),
    ...(conditionFacts ?? {}),
    ...(stepTransitionFacts ? { stepTransitionFacts: stepTransitionFacts.byType } : {}),
    ...(stepTransitionFacts ? { stepCollectiveFacts: stepTransitionFacts.collective } : {}),
    ...(stepTemplateFacts ? { stepTemplateFacts } : {}),
  });
  // Формулы слотов (#632, Р12; A8-1): форма AST проверена общей грамматикой,
  // типы и совместимость с типом поля выводит движок — для этого нужен реестр
  // атрибутов (номер → тип). Без формул лишнего чтения реестра нет.
  // Формулы-условия/проверки (#635) проверяет тот же движок (результат — истина).
  if (hasSlotFormulas(ctx.document) || hasConditionFormulas(ctx.document)) {
    const definitions = await deps.registry.definitions({}, ctx.tx);
    problems.push(...checkWorkflowFormulas(ctx.document, { category: ctx.category, definitions }));
  }
  problems.push(...(await checkWorkflowRegistries(deps.registries, ctx.document, ctx.tx)));
  if (problems.some((problem) => problem.severity === 'error')) {
    throw new DomainException(
      ErrorCode.WORKFLOW_INVALID,
      // Текст отказа — по первому блокирующему дефекту с именем хозяина
      // (ответ владельца 12.11): «В действии «X» включено окно, но не
      // выбрано ни одного раздела…».
      publishRejectionMessage(ctx.document, problems),
      { problems },
    );
  }
}

/** Полная серверная приёмка документа публикации (#433): проверки документа
 *  + сверка ссылок с живым маршрутом. Возвращает загруженный маршрут — он
 *  нужен плану публикации. */
export async function assertPublishable(
  deps: Parameters<typeof checkDocumentForPublish>[0],
  ctx: Parameters<typeof checkDocumentForPublish>[1] & {
    migrations: readonly WorkflowMigration[];
    load: () => Promise<LoadedWorkflow>;
  },
): Promise<LoadedWorkflow> {
  await checkDocumentForPublish(deps, ctx);
  const loaded = await ctx.load();
  serverChecksOf(loaded, ctx.document, ctx.migrations);
  return loaded;
}

/**
 * Живые сотрудники проверки документа (#432, #448): пресеты формы создания
 * (их посчитал `creationFactsOf`) и владельцы правил — уволенный владелец
 * правила не публикуется: уведомление об автоотключении уходило бы в никуда.
 * Лишнего запроса нет — без владельцев правил набор остаётся прежним.
 */
async function activeUserIdsOf(
  presets: ReadonlySet<string> | undefined,
  document: WorkflowDocument,
  deps: { profiles: UserProfileReader },
  tx: TransactionClient,
): Promise<ReadonlySet<string> | undefined> {
  const ownerIds = ruleOwnerIdsOf(document);
  if (ownerIds.length === 0) return presets;
  const activeOwners = await deps.profiles.filterActiveUserIds(ownerIds, tx);
  return new Set([...(presets ?? []), ...activeOwners]);
}

/** id владельцев правил документа (без повторов). */
function ruleOwnerIdsOf(document: WorkflowDocument): string[] {
  const ids = new Set<string>();
  for (const rule of document.rules ?? []) {
    if (rule.ownerId) ids.add(rule.ownerId);
  }
  return [...ids];
}

/**
 * Факты шагов (#634): для каждого типа из цели «Перевести по кнопке» — id
 * живых переходов его опубликованного маршрута и отдельно id коллективных
 * кнопок (#434): отметки ставит человек, шаг такую кнопку не нажимает
 * (#448). Документ с шагом на кнопку чужого/удалённого маршрута ловится
 * здесь (`step_transition_unknown`), а не в рантайме нажатия. Читается один
 * раз на публикацию; без таких шагов (в том числе вложенных в «для каждой
 * записи») — ни одного запроса.
 */
async function stepTransitionFactsOf(
  deps: {
    types: ProcessTypesRepository;
    workflows: WorkflowRepository;
    nodeKinds: FieldBindingTargetReader;
  },
  document: WorkflowDocument,
  tx: TransactionClient,
): Promise<
  | {
      byType: ReadonlyMap<string, ReadonlySet<string>>;
      collective: ReadonlySet<string>;
    }
  | undefined
> {
  const typeIds = buttonTypeIdsOf(document);
  if (typeIds.length === 0) return undefined;
  const projectTypes = (await deps.nodeKinds.projectTypes?.()) ?? [];
  const projectWorkflowByType = new Map(
    projectTypes
      .filter((type): type is typeof type & { workflowId: string } => Boolean(type.workflowId))
      .map((type) => [type.id, type.workflowId] as const),
  );
  const byType = new Map<string, ReadonlySet<string>>();
  const collective = new Set<string>();
  for (const typeId of typeIds) {
    const workflowId =
      (await deps.types.workflowIdOf(typeId)) ?? projectWorkflowByType.get(typeId) ?? null;
    const workflow = workflowId ? await deps.workflows.load(workflowId, tx) : null;
    byType.set(typeId, new Set((workflow?.transitions ?? []).map((transition) => transition.id)));
    for (const transition of workflow?.transitions ?? []) {
      if (transition.press) collective.add(transition.id);
    }
  }
  return { byType, collective };
}

/** typeId кнопок-целей шагов `transition` документа (вложенные — тоже). */
function buttonTypeIdsOf(document: WorkflowDocument): string[] {
  const ids = new Set<string>();
  const collect = (steps: readonly WorkflowStep[]): void => {
    for (const step of steps) {
      if (step.kind === 'for_each') {
        collect(step.steps);
      } else if (step.kind === 'transition' && step.to.kind === 'button' && step.to.typeId) {
        ids.add(step.to.typeId);
      }
    }
  };
  for (const steps of stepListsOf(document)) {
    collect(steps);
  }
  return [...ids];
}

/** Шаги всех владельцев документа: кнопки-переходы, действия (#633) и
 *  правила (#448) — факты шагов собираются по всем. */
function stepListsOf(document: WorkflowDocument): readonly (readonly WorkflowStep[])[] {
  return [
    ...document.transitions.map((transition) => transition.rules.steps),
    ...(document.actions ?? []).map((action) => action.rules.steps),
    ...(document.rules ?? []).map((rule) => rule.steps),
  ];
}

/** Факт шаблона задачи (#436) — форма `WorkflowStepFacts['templates']`. */
interface TemplateFact {
  typeId: string;
  archived: boolean;
  assigneeKind: 'people' | 'picked' | 'picked_head' | 'ask' | null;
}

/**
 * Факты шаблонов задач (#436): id шаблона → его тип, архив и вид
 * исполнителя. Удалённый шаблон в карту не попадает — проверка называет шаг
 * неопубликованным (`step_template_unknown`), а не «архивным». Читается один
 * раз на публикацию; без шагов «Создать задачи по шаблону» (в том числе
 * вложенных в «для каждой записи») — ни одного запроса.
 */
async function stepTemplateFactsOf(
  deps: { templates: TaskTemplatesRepository },
  document: WorkflowDocument,
  tx: TransactionClient,
): Promise<ReadonlyMap<string, TemplateFact> | undefined> {
  const ids = templateIdsOf(document);
  if (ids.length === 0) return undefined;
  const facts = new Map<string, TemplateFact>();
  for (const id of ids) {
    const template = await deps.templates.findById(id, tx);
    if (!template) continue;
    facts.set(id, {
      typeId: template.typeId,
      archived: template.archivedAt !== null,
      assigneeKind: template.assignee?.kind ?? null,
    });
  }
  return facts;
}

/** id шаблонов шагов `create_tasks` документа (вложенные — тоже). */
function templateIdsOf(document: WorkflowDocument): string[] {
  const ids = new Set<string>();
  const collect = (steps: readonly WorkflowStep[]): void => {
    for (const step of steps) {
      if (step.kind === 'for_each') {
        collect(step.steps);
      } else if (step.kind === 'create_tasks' && step.templateId) {
        ids.add(step.templateId);
      }
    }
  };
  for (const steps of stepListsOf(document)) {
    collect(steps);
  }
  return [...ids];
}
