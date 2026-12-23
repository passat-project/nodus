import {
  checkWorkflowDocument,
  ErrorCode,
  hasConditionFormulas,
  hasConditionRules,
  Permission,
  type CreationScope,
  type ProcessCategory,
  type WorkflowDocument,
  type WorkflowMigration,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import { DomainException } from '../../../../core/errors/domain-exception.js';
import type { UserProfileReader } from '../../../../core/ports/user-profile.port.js';
import type { CustomFieldRegistry } from '../../../custom-fields/ports/custom-field-registry.port.js';
import type { FieldBindingTargetReader } from '../../../projects/ports/field-binding-targets.port.js';
import type { ProjectActor, ProjectReader } from '../../../projects/ports/project-reader.port.js';
import type { RegistryReader } from '../../../registries/ports/registry-reader.port.js';
import type { ProcessCatalogReader } from '../../ports/process-catalog-reader.port.js';
import { creationFactsOf } from './creation-facts.js';
import { customFieldFactsOf } from './custom-field-facts.js';
import { publishedStartBranchesOf } from './document-of.js';
import { checkWorkflowFormulas, hasSlotFormulas } from './workflow-formula-checks.js';
import { conditionFactsOf } from './condition-facts.js';
import { checkWorkflowRegistries } from './publish-registry-checks.js';
import { publishRejectionMessage } from './publish-rejection.js';
import { stepTemplateFactsOf, stepTransitionFactsOf } from './publish-step-facts.js';
import { ProcessTypesRepository } from '../../types/process-types.repository.js';
import { TaskTemplatesRepository } from '../../templates/task-templates.repository.js';
import type { LoadedWorkflow } from '../workflow.repository.js';
import { WorkflowRepository } from '../workflow.repository.js';

/** Системные коды стадий писем, критичные для логики регистрации, отправки и журналов:
 *  архивация и смена несовместимой системной группы/итога для них запрещены. */
const PROTECTED_LETTER_STAGES: Readonly<
  Record<string, { systemState: string; outcome?: string | null }>
> = {
  new: { systemState: 'backlog' },
  draft: { systemState: 'backlog' },
  on_registration: { systemState: 'active' },
  on_resolution: { systemState: 'active' },
  ready_to_send: { systemState: 'active' },
  sending: { systemState: 'active' },
  awaiting_close: { systemState: 'active' },
  sent: { systemState: 'closed', outcome: 'success' },
  not_registered: { systemState: 'closed', outcome: 'cancelled' },
};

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
  savedStartBranches?: unknown,
  category?: ProcessCategory,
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
  // Ветки старта (#1808 Р5): уникальность id, принадлежность существующих UUID
  // текущему маршруту и проверка целевых статусов внутри документа.
  const existingBranchIds = new Set(publishedStartBranchesOf(savedStartBranches).map((b) => b.id));
  const seenBranchIds = new Set<string>();
  for (const branch of document.startBranches ?? []) {
    if (seenBranchIds.has(branch.id)) {
      throw new DomainException(
        ErrorCode.WORKFLOW_INVALID,
        'Duplicate start branch id in document',
      );
    }
    seenBranchIds.add(branch.id);
    if (!branch.id.startsWith('new:') && !existingBranchIds.has(branch.id)) {
      throw new DomainException(
        ErrorCode.WORKFLOW_INVALID,
        'Document references foreign start branches',
      );
    }
    if (!docStageIds.has(branch.toStageId)) {
      throw new DomainException(
        ErrorCode.WORKFLOW_INVALID,
        'Start branch target is not a stage of the document',
      );
    }
  }
  // Для маршрутов писем запрещаем удалять критичные системные стадии и менять их
  // системную группу/итог на несовместимую (переименование и цвет допустимы).
  if (category === 'letter') {
    const docStageById = new Map(document.stages.map((s) => [s.id, s]));
    for (const live of loaded.stages) {
      if (!live.code) continue;
      const spec = PROTECTED_LETTER_STAGES[live.code];
      if (!spec) continue;
      const next = docStageById.get(live.id);
      if (!next) {
        throw new DomainException(
          ErrorCode.WORKFLOW_INVALID,
          `System letter stage "${live.code}" cannot be archived`,
          { stageId: live.id, code: live.code },
        );
      }
      const outcomeMismatch = spec.outcome !== undefined && (next.outcome ?? null) !== spec.outcome;
      if (next.systemState !== spec.systemState || outcomeMismatch) {
        throw new DomainException(
          ErrorCode.WORKFLOW_INVALID,
          `System letter stage "${live.code}" cannot change system state or outcome`,
          { stageId: live.id, code: live.code },
        );
      }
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
    /** Каталог процессов: проверка доступа к шаблонам задач в `create_tasks` без `workflow.manage`. */
    catalog?: Pick<ProcessCatalogReader, 'canUseTaskTemplate'>;
    /** Ридер проектов (#1390): проверка живого/допустимого проекта в скрытом пресете `project`. */
    projects?: ProjectReader;
  },
  ctx: {
    document: WorkflowDocument;
    category: ProcessCategory;
    typeId?: string;
    /** Все типы маршрута (#646): привязки проверяются пересечением. */
    typeIds?: readonly string[];
    /** Настройки «Где создаётся» типов маршрута — проверка совместимости пресета `project` (#1390). */
    creationScopes?: readonly CreationScope[];
    /** У типа настроена серия номеров (#55): маршрут письма с
     *  `assign_number` без неё публиковать нельзя. */
    numberingConfigured?: boolean;
    /** Актор публикации: проверяется на доступ к реестрам при настройке маршрута проекта (#856). */
    actor?: ProjectActor;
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
    ? (await deps.registry.definitions({ includeNumbering: true }, ctx.tx))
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
    {
      category: ctx.category,
      actor: ctx.actor,
      projects: deps.projects,
      creationScopes: ctx.creationScopes,
      startBranches: ctx.document.startBranches,
    },
  );
  // Сначала проверяем границы прав редактора маршрута проекта и ссылки на реестры (403 до загрузки фактов, #856).
  const registryProblems = await checkWorkflowRegistries(deps.registries, ctx.document, ctx.tx, {
    category: ctx.category,
    actor: ctx.actor,
    customFields: deps.registry,
    nodeKinds: deps.nodeKinds,
    catalog: deps.catalog,
  });
  const projectTypesOnly =
    ctx.category === 'project' &&
    ctx.actor !== undefined &&
    !ctx.actor.permissions.includes(Permission.WORKFLOW_MANAGE);
  // Живые сотрудники проверки документа: пресеты формы создания и владельцы
  // правил (#448) — уволенный владелец правила не публикуется.
  const activeUserIds = await activeUserIdsOf(creation.activeUserIds, ctx.document, deps, ctx.tx);
  // Факты общей выборки (#635): для редактора проекта без `workflow.manage` — только типы проектов (без оракула скрытых типов задач).
  const conditionFacts = hasConditionRules(ctx.document)
    ? await conditionFactsOf(
        { types: deps.types, workflows: deps.workflows, nodeKinds: deps.nodeKinds },
        ctx.document,
        ctx.tx,
        { projectTypesOnly },
      )
    : undefined;
  // Шаги (#634): цель «Перевести по кнопке» обязана быть живой кнопкой
  // опубликованного маршрута своего типа. Без таких шагов — без чтений.
  const stepTransitionFacts = await stepTransitionFactsOf(deps, ctx.document, ctx.tx, {
    projectTypesOnly,
  });
  // Шаблоны задач (#436): шаг «Создать задачи по шаблону» публикуется только
  // с живым шаблоном — удалённый или архивный ловится здесь, а не на нажатии.
  const stepTemplateFacts = await stepTemplateFactsOf(deps, ctx.document, ctx.tx);
  const problems = checkWorkflowDocument(ctx.document, {
    customFields,
    category: ctx.category,
    definitions: creation.definitions,
    activeUserIds,
    ...(creation.activeProjectIds ? { activeProjectIds: creation.activeProjectIds } : {}),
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
    // Включаем `employeeOnly`-атрибуты, чтобы формулы с полями карточки сотрудника типизировались (#1808 Р2).
    const definitions = await deps.registry.definitions({ includeEmployeeOnly: true }, ctx.tx);
    problems.push(...checkWorkflowFormulas(ctx.document, { category: ctx.category, definitions }));
  }
  problems.push(...registryProblems);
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
    savedStartBranches?: unknown;
    load: () => Promise<LoadedWorkflow>;
  },
): Promise<LoadedWorkflow> {
  await checkDocumentForPublish(deps, ctx);
  const loaded = await ctx.load();
  serverChecksOf(loaded, ctx.document, ctx.migrations, ctx.savedStartBranches, ctx.category);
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
