/* eslint-disable nodus-internal/max-lines-warn -- шаг «Создать задачи по шаблону» (#436/#463): режимы × места × исполнитель × строки окна — один сценарий шага */
import {
  creationSlots,
  customFieldKey,
  effectiveCreationForm,
  ErrorCode,
  type CatalogStep,
  type CreationForm,
  type CreateTasksPickSource,
  type StepFailureReason,
  type StepTaskInput,
  type TaskTemplate,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import { DomainException } from '../../../../core/errors/domain-exception.js';
import type {
  StepTaskCreateInput,
  WorkflowTaskCreator,
} from '../../../../core/ports/workflow-step-target.port.js';
import type { ConditionRecordData } from '../../../custom-fields/ports/condition-records.port.js';
import type { ProcessCatalogReader } from '../../ports/process-catalog-reader.port.js';
import type { TaskTemplatesRepository } from '../../templates/task-templates.repository.js';
import type { ResolveCreationService } from '../../types/resolve-creation.service.js';
import type { ConditionRuntime } from '../conditions/evaluator.service.js';
import type { StepPickOptions } from './step-pick-options.service.js';
import { EMPTY_RECORD } from './step-runner.helpers.js';
import type { StepReportEntry, StepRunContext, StepRunner } from './step-runner.service.js';
import { templateValuesOf, type TemplateValuesSource } from './step-template-values.js';

type CreateTasksStep = Extract<CatalogStep, { kind: 'create_tasks' }>;

/** Ввод окна дозаполнения шага (`TransitionFormInput.steps[stepId]`). */
export interface CreateTasksInput {
  picks?: string[];
  /** Исполнитель каждой задачи: ключ — отмеченное значение, у одиночной
   *  задачи — `''`. Принимается только правилом `ask` или `editable`. */
  assignees?: Record<string, string>;
  nodeId?: string;
  /** Форма создания типа шаблона (#463, шаг с `form: true`, режим «одна
   *  задача»): что нажавший ввёл поверх значений шаблона. У шага без формы
   *  игнорируется — подделанный ввод не доверяем. */
  task?: StepTaskInput;
  /** Строки поручений (#463, режим `rows`): по задаче на строку — название,
   *  исполнитель и срок строки перекрывают значения шаблона. */
  rows?: CreateTasksRow[];
  /** Значения колонок реестра для шага `add_registry_row` с `form: true` (#557). */
  registryFields?: Record<string, unknown>;
}

/** Строка окна режима `rows` (#463): название обязательно, исполнитель и
 *  срок — перекрывают значения шаблона. */
export interface CreateTasksRow {
  title: string;
  assigneeId?: string;
  deadline?: string;
}

/** Что исполнителю шагов нужно от окружения — без знания о модулях. */
export interface CreateTasksDeps extends TemplateValuesSource {
  creator: WorkflowTaskCreator;
  template(tx: TransactionClient, id: string): Promise<TaskTemplate | null>;
  /** Исходная запись (папка, проект, родитель) — общая выборка `self`. */
  source: ConditionRecordData;
  /** Варианты источника галочек (значение → подпись): окно предлагает только
   *  их, поэтому отмеченное вне списка — подделка ввода, а не новое значение.
   *  У источника `employees` списка нет — это проверка присланных значений.
   *  Той же проверкой режим строк (#463) убеждается, что исполнитель строки —
   *  действующий сотрудник. */
  pickOptions(
    pick: CreateTasksPickSource,
    values: readonly string[],
  ): Promise<ReadonlyMap<string, string>>;
  /** Исполнитель шаблона «из записи/поля/роли» (первый подходящий). */
  people(template: TaskTemplate): Promise<string | null>;
  /** Руководители подразделений пачкой (`Map<подразделение, руководитель>`):
   *  исполнитель задачи «руководителю отмеченного подразделения». */
  heads(departmentIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /** Значение папки из поля-ссылки исходной записи. */
  refNode(field: string): Promise<string | null>;
  /** Форма создания типа шаблона (с учётом pre-open веток старта #1808 — тот же
   *  расчёт, что у окна дозаполнения): по ней фильтруется ввод формы `task` (#463). */
  creationForm(
    template: TaskTemplate,
    place?: { nodeId: string | null; parentId: string | null },
  ): Promise<CreationForm>;
  creatorId: string;
  origin: Pick<StepTaskCreateInput['origin'], 'ownerKind' | 'ownerId' | 'ownerName'>;
  /** Списание операций из сквозного бюджета до создания пачки задач. */
  consumeOps?: (count: number) => Promise<void>;
  fail(reason: StepFailureReason, record?: { id: string; name: string } | null): Promise<Error>;
}

/**
 * Шаг «Создать задачи по шаблону» (#436): одна задача, по задаче на каждое
 * отмеченное значение или по задаче на строку окна (#463), в месте шага, с
 * происхождением. Защита от повтора — до создания, в той же транзакции:
 * одиночная кнопка не срабатывает, пока созданное ею из этой записи не
 * закрыто; в режиме «по каждому» нельзя повторно выдать незакрытое значение;
 * к строкам окна защита не применяется — поручений у записи сколько угодно.
 * Любой отказ — исключение: нажатие откатывается целиком (ничего не создано).
 */
export async function runCreateTasks(
  tx: TransactionClient,
  step: CreateTasksStep,
  input: CreateTasksInput | undefined,
  deps: CreateTasksDeps,
): Promise<{ id: string; name: string }[]> {
  const template = step.templateId ? await deps.template(tx, step.templateId) : null;
  if (!template || template.archivedAt !== null) throw await deps.fail('template_missing');

  // Строки окна (#463): по задаче на строку, пусто — отказ. Строки заменяют
  // галочки: значений источника у этого режима нет.
  const rows = step.mode.kind === 'rows' ? await rowsOf(input, deps) : null;
  const values: (string | null)[] =
    step.mode.kind === 'single'
      ? [null]
      : step.mode.kind === 'rows'
        ? []
        : [...new Set(input?.picks ?? [])];
  if (rows === null && values.length === 0) throw await deps.fail('step_input_missing');
  // Отмеченное значение обязано быть вариантом источника: окно предлагает
  // только их, поэтому чужое значение — подделанный ввод, а не новая галочка.
  // У источника `employees` списка нет: варианты — проверка присланных
  // значений (действующий сотрудник), уволенный id отказ и получает.
  const options =
    step.mode.kind === 'per_value'
      ? await deps.pickOptions(
          step.mode.source,
          values.filter((value): value is string => value !== null),
        )
      : new Map<string, string>();
  if (
    step.mode.kind === 'per_value' &&
    values.some((value) => value === null || !options.has(value))
  ) {
    throw await deps.fail('step_input_missing');
  }

  const source = deps.source;
  if (step.untilClosed && rows === null) {
    // Вложенный шаг «для каждой записи»: строка цикла движком не залочена —
    // берём её, чтобы «прочитал открытые происхождения → создал» не
    // разъехалось с параллельным нажатием (у нажатой записи лок повторный).
    await deps.creator.lockSource(tx, { kind: source.kind, id: source.id });
    const open = await deps.creator.openOrigins(tx, { kind: source.kind, id: source.id }, step.id);
    const blocking =
      step.mode.kind === 'single'
        ? open[0]
        : open.find((origin) => origin.valueKey !== null && values.includes(origin.valueKey));
    if (blocking) {
      throw await deps.fail('still_open', { id: blocking.taskId, name: blocking.name });
    }
  }

  const place = await placeOf(step, input, deps);
  const rule = template.assignee;
  // Исполнитель по умолчанию от правила шаблона (#436): `people` — один
  // человек на все задачи шага, `picked` — отмеченный сотрудник,
  // `picked_head` — руководитель отмеченного подразделения. Считается до
  // создания: пустое правило — отказ, а не задача без назначенного человека.
  const defaults: AssigneeDefaults = {
    people: rule?.kind === 'people' ? await deps.people(template) : null,
    heads:
      rule?.kind === 'picked_head'
        ? await deps.heads(values.filter((value): value is string => value !== null))
        : new Map<string, string>(),
  };
  const templateValues = await templateValuesOf(deps, template);
  const baseTitle = templateValues.title;
  // Форма создания в окне (#463, #1808): только у шага с `form: true` в режиме «одна
  // задача» — у остальных ввод `task` не доверяем.
  const overrides = await formOverrides(step, input, template, place, deps);
  const priority = overrides?.priority ?? templateValues.priority;
  // Описание: форма окна перекрывает значение шаблона (#463); пусто — без описания.
  const description = overrides?.description ?? templateValues.description;

  const items: TaskItem[] = [];
  if (rows !== null) {
    // Строка окна (#463): название, исполнитель и срок строки — поверх
    // значений шаблона. Исполнитель строки заменяет правило без `editable`:
    // строку пишет нажавший. Подпись « → имя» к названию не добавляется.
    for (const row of rows) {
      items.push({
        title: row.title,
        // Исполнителя строки задаёт сама строка; нет его — правило шаблона.
        // Прежние `assignees` окна (галочки) к строкам не применяются.
        assigneeId: row.assigneeId ?? (await assigneeOf(rule, '', null, undefined, defaults, deps)),
        deadline: row.deadline ?? templateValues.deadline,
        valueKey: null,
      });
    }
  } else {
    for (const value of values) {
      const label = value === null ? null : (options.get(value) ?? null);
      items.push({
        title: overrides?.title ?? (label ? `${baseTitle} → ${label}` : baseTitle),
        assigneeId:
          overrides?.assigneeId ??
          (await assigneeOf(rule, value ?? '', value, input, defaults, deps)),
        deadline: overrides?.deadline ?? templateValues.deadline,
        valueKey: value,
      });
    }
  }

  if (items.length > 0 && deps.consumeOps) {
    await deps.consumeOps(items.length);
  }
  const created: { id: string; name: string }[] = [];
  for (const item of items) {
    created.push(
      await createGuarded(tx, deps, {
        typeId: template.typeId,
        title: item.title,
        ...(description ? { description } : {}),
        projectId: source.projectId,
        nodeId: place.nodeId,
        parentId: place.parentId,
        assigneeId: item.assigneeId,
        deadline: item.deadline,
        ...(priority ? { priority } : {}),
        // Поля шаблона — база, введённое в форме типа — поверх (Р4 формы).
        customFields: { ...templateValues.customFields, ...(overrides?.customFields ?? {}) },
        ...(overrides?.coexecutorIds ? { coexecutorIds: overrides.coexecutorIds } : {}),
        ...(overrides?.observerIds ? { observerIds: overrides.observerIds } : {}),
        // Поручение из конфиденциального письма (#463): видимость источника.
        confidential: source.confidential === true,
        creatorId: deps.creatorId,
        origin: {
          sourceKind: source.kind as StepTaskCreateInput['origin']['sourceKind'],
          sourceId: source.id,
          ...deps.origin,
          stepId: step.id,
          valueKey: item.valueKey,
        },
        ...(place.relation ? { relation: place.relation } : {}),
      }),
    );
  }
  return created;
}

/**
 * Ввод формы создания задачи в окне (#463): принимается только у шага с
 * `form: true` в режиме «одна задача» — иначе подделанный `task` не доверяем.
 * Ввод проверяется формой создания типа шаблона (та же `effectiveCreationForm`,
 * что у окна): `customFields` проходят только РЕДАКТИРУЕМЫЕ слоты — атрибут
 * вне формы и скрытое пресетом значение отбрасываются (их задаёт тип или
 * шаблон), исполнитель формы — только действующий сотрудник (форма — это
 * разрешение нажавшего выбрать человека, но не назначение уволенному).
 */
async function formOverrides(
  step: CreateTasksStep,
  input: CreateTasksInput | undefined,
  template: TaskTemplate,
  place: { nodeId: string | null; parentId: string | null },
  deps: CreateTasksDeps,
): Promise<StepTaskInput | null> {
  if (step.form !== true || step.mode.kind !== 'single') return null;
  const task = input?.task;
  if (!task) return null;
  const editable = new Set(
    creationSlots(await deps.creationForm(template, place))
      .filter((slot) => slot.preset === null)
      .map((slot) => slot.key),
  );
  const customFields = Object.fromEntries(
    Object.entries(task.customFields ?? {}).filter(([id]) => editable.has(customFieldKey(id))),
  );
  if (task.assigneeId) {
    const active = await deps.pickOptions({ kind: 'employees' }, [task.assigneeId]);
    if (!active.has(task.assigneeId)) throw await deps.fail('step_input_missing');
  }
  return { ...task, customFields };
}

/** Исполнители по правилу шаблона, посчитанные до создания задач. */
interface AssigneeDefaults {
  /** Человек правила «из записи/поля/роли» (один на все задачи шага). */
  people: string | null;
  /** Руководители отмеченных подразделений: значение галочки → сотрудник. */
  heads: ReadonlyMap<string, string>;
}

/** Одна создаваемая задача шага: строка окна (#463) или отмеченное значение
 *  (#436) — дальше общий путь создания. */
interface TaskItem {
  title: string;
  assigneeId: string | null;
  deadline: string | null;
  /** Происхождение: значение галочки; у строки окна — `null`. */
  valueKey: string | null;
}

/**
 * Строки окна режима `rows` (#463): каждая — задача. Строк нет — отказ
 * `step_input_missing`. Исполнитель строки обязан быть действующим
 * сотрудником: строку пишет нажавший, поэтому чужой или уволенный id —
 * подделка ввода (та же проверка присланных значений, что у галочек
 * источника `employees`), а не новое назначение.
 */
async function rowsOf(
  input: CreateTasksInput | undefined,
  deps: CreateTasksDeps,
): Promise<CreateTasksRow[]> {
  const rows = input?.rows ?? [];
  if (rows.length === 0) throw await deps.fail('step_input_missing');
  const assignees = [...new Set(rows.flatMap((row) => (row.assigneeId ? [row.assigneeId] : [])))];
  if (assignees.length > 0) {
    const active = await deps.pickOptions({ kind: 'employees' }, assignees);
    if (assignees.some((id) => !active.has(id))) throw await deps.fail('step_input_missing');
  }
  return rows;
}

/**
 * Исполнитель одной создаваемой задачи (#436): ввод окна (только у правила
 * `ask` или `editable` — иначе ввод игнорируется) → правило шаблона →
 * `null` (постановщик). Правило дало пусто (уволен, пустая роль, у
 * подразделения нет руководителя) — отказ `people_empty`; `ask` без ввода —
 * `step_input_missing`: нажавшего молча не подставляем.
 */
async function assigneeOf(
  rule: TaskTemplate['assignee'],
  key: string,
  value: string | null,
  input: CreateTasksInput | undefined,
  defaults: AssigneeDefaults,
  deps: CreateTasksDeps,
): Promise<string | null> {
  if (rule !== null && (rule.kind === 'ask' || rule.editable)) {
    const replaced = input?.assignees?.[key];
    if (replaced) return replaced;
  }
  if (rule === null) return null;
  const fromRule =
    rule.kind === 'people'
      ? defaults.people
      : rule.kind === 'picked'
        ? value
        : rule.kind === 'picked_head'
          ? value === null
            ? null
            : (defaults.heads.get(value) ?? null)
          : null;
  if (fromRule === null) {
    throw await deps.fail(rule.kind === 'ask' ? 'step_input_missing' : 'people_empty');
  }
  return fromRule;
}

/** Отказы применимости типа к месту (#665): шаг называет причину человеком. */
const TYPE_NOT_ALLOWED: ReadonlySet<string> = new Set([
  ErrorCode.PROCESS_TYPE_NOT_ALLOWED_IN_PROJECT,
  ErrorCode.PROCESS_TYPE_PROJECT_REQUIRED,
]);

/** Создание задачи шагом: «тип нельзя создавать в этом месте» (#665) —
 *  отказ шага `type_not_allowed`, а не системный 422 без номера шага. */
async function createGuarded(
  tx: TransactionClient,
  deps: CreateTasksDeps,
  input: StepTaskCreateInput,
): Promise<{ id: string; name: string }> {
  try {
    return await deps.creator.create(tx, input);
  } catch (error) {
    if (error instanceof DomainException && TYPE_NOT_ALLOWED.has(error.code)) {
      throw await deps.fail('type_not_allowed');
    }
    throw error;
  }
}

async function placeOf(
  step: CreateTasksStep,
  input: CreateTasksInput | undefined,
  deps: CreateTasksDeps,
): Promise<{
  nodeId: string | null;
  parentId: string | null;
  relation?: StepTaskCreateInput['relation'];
}> {
  const source = deps.source;
  const sameFolder = source.kind === 'node' ? source.id : source.nodeId;
  switch (step.place.kind) {
    case 'same_folder':
      return { nodeId: sameFolder, parentId: null };
    case 'project_root':
      return { nodeId: null, parentId: null };
    case 'window_folder':
      // Папку выбирают только в проекте: у записи без проекта папок нет, и
      // публикация этого знать не может — рантайм-отказ объясняет причину.
      if (source.projectId === null) throw await deps.fail('step_input_missing');
      if (!input?.nodeId) throw await deps.fail('step_input_missing');
      return { nodeId: input.nodeId, parentId: null };
    case 'ref_field':
      // Ссылка на папку у записи без проекта: задачу положить некуда.
      if (source.projectId === null) throw await deps.fail('record_unsupported');
      return { nodeId: await deps.refNode(step.place.field), parentId: null };
    case 'subtask':
      if (source.kind !== 'task') throw await deps.fail('record_unsupported');
      return { nodeId: source.nodeId, parentId: source.id };
    case 'related':
      if (source.kind !== 'task') throw await deps.fail('record_unsupported');
      return {
        nodeId: source.nodeId,
        parentId: null,
        relation: { kind: step.place.relation, toTaskId: source.id },
      };
  }
}

/** Сервисы шага создания задач, которые держит исполнитель шагов. */
export interface CreateTasksServices {
  creator: WorkflowTaskCreator;
  templates: Pick<TaskTemplatesRepository, 'findById'>;
  /** Варианты галочек источника (#436): подписи и проверка подделки ввода;
   *  он же отдаёт руководителей подразделений (тот же порт оргструктуры). */
  picks: StepPickOptions;
  /** Каталог типов (#463): форма создания типа шаблона для фильтра ввода
   *  формы окна — тот же порт, что у окна (`StepInputs.formOf`). */
  catalog: Pick<ProcessCatalogReader, 'typeById'>;
  /** Подбор pre-open ветки старта для формы создания (#1808). */
  resolveCreation?: ResolveCreationService;
}

/** Создать задачи по шаблону (#436) — логика в `runCreateTasks`, здесь —
 *  связь с окружением исполнителя (выборка, формулы, люди, отказ). */
export async function createTasksStep(
  runner: StepRunner,
  services: CreateTasksServices,
  tx: TransactionClient,
  step: Extract<CatalogStep, { kind: 'create_tasks' }>,
  path: string,
  ctx: StepRunContext,
  runtime: ConditionRuntime,
): Promise<StepReportEntry> {
  const [source] = (await runtime.matching({ subject: { kind: 'self' }, where: [] })).records;
  if (!source) throw await runner.failure(tx, ctx, path, step.kind, 'record_unsupported', null);
  const creatorId =
    ctx.owner.kind === 'rule'
      ? ((await runner.people(tx, ctx.host, { kind: 'record', role: 'assignee' }))[0] ??
        ctx.actor.id)
      : ctx.actor.id;
  const created = await runCreateTasks(tx, step, ctx.inputs?.[step.id], {
    creator: services.creator,
    template: (innerTx, id) => services.templates.findById(id, innerTx),
    source,
    pickOptions: async (pick, values) => {
      // Источник `employees` (#463): списка нет, проверяются присланные
      // значения — действующие сотрудники с именами.
      const options =
        pick.kind === 'employees'
          ? await services.picks.pickedOf(tx, values)
          : await services.picks.options(tx, source, pick, ctx.actor);
      return new Map(options.map((option) => [option.value, option.label]));
    },
    text: async (formula) => runner.text(tx, { kind: 'formula', formula }, path, step.kind, ctx),
    fields: async (writes) => runner.values(tx, writes, path, step.kind, ctx),
    people: async (template) =>
      template.assignee?.kind === 'people'
        ? ((await runner.people(tx, ctx.host, template.assignee.people))[0] ?? null)
        : null,
    heads: async (departmentIds) => services.picks.headsOf(departmentIds, tx),
    refNode: async (field) => {
      const value = source.values[field.replace(/^cf\./, '')];
      return typeof value === 'string' ? value : null;
    },
    // Форма создания типа шаблона — тот же расчёт, что у окна (StepInputs, #1808):
    // учитывает pre-open ветки старта по контексту места; тип, который шаг создать
    // не может (нет/архивный), даёт умолчание категории — нажатие всё равно откажет.
    creationForm: async (template, place) => {
      const type = await services.catalog.typeById(template.typeId);
      if (!type) return effectiveCreationForm(null, 'task');
      if (services.resolveCreation) {
        return services.resolveCreation.resolveFormForContext(type, {
          actor: ctx.owner.kind === 'rule' ? undefined : ctx.actor,
          trustHost: true,
          projectId: source.projectId,
          nodeId: place?.nodeId ?? null,
          parentId: place?.parentId ?? null,
          tx,
        });
      }
      return effectiveCreationForm(type.creationForm, type.category);
    },
    creatorId,
    origin: { ownerKind: ctx.owner.kind, ownerId: ctx.owner.id, ownerName: ctx.owner.name },
    consumeOps: (count) => runner.consumeOps(tx, ctx, path, step.kind, count),
    fail: async (reason, record) =>
      runner.failure(
        tx,
        ctx,
        path,
        step.kind,
        reason,
        record ? { ...EMPTY_RECORD, id: record.id, name: record.name } : null,
      ),
  });
  return {
    step: path,
    kind: step.kind,
    skipped: false,
    records: created.map((task) => ({ kind: 'task', id: task.id })),
  };
}
