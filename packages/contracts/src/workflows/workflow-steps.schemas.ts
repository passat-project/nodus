/* eslint-disable nodus-internal/max-lines-warn -- #463 расширил реестр одной ответственности; разрез — долг #785 */
import { z } from 'zod';

import { customFieldKeySchema } from '../custom-fields/custom-field-key.js';
import { customFieldValueSchema } from '../custom-fields/custom-field-values.js';
import { formulaNodeSchema, formulaRelationKindSchema } from '../custom-fields/formula.js';
import { projectRoleSchema } from '../projects/project-primitives.schemas.js';
import {
  CONDITION_LIMITS,
  conditionPredicateSchema,
  conditionQuerySchema,
  conditionSubjectSchema,
} from './condition-query.js';
import type { ProcessCategory } from './process-type.schemas.js';
import { docIdSchema, stageOutcomeSchema } from './workflow-primitives.schemas.js';
import { workflowActorRoleSchema } from './workflow-roles.js';

/**
 * Каталог шагов ядра (#634, ADR-0037 п.6, unified-model §7 «Шаги — одно
 * место»): что кнопка (переход или действие), правило (#448) и ветка схемы
 * (#38) делают за человека. Один список шагов одного каталога у каждого
 * владельца; реестр ЗАКРЫТ — новый вид = расширение union + исполнитель на
 * сервере + проверка публикации (настройка, которую движок принял, но не
 * исполняет, — ошибка публикации, а не тихий пропуск).
 *
 * Шаги выполняются по порядку, от имени системы в пределах настроенного, в
 * одной транзакции с нажатием: ошибка шага откатывает нажатие целиком.
 * Слов предметной области в каталоге нет: только записи, поля, связи, люди.
 */

export const STEP_LIMITS = {
  /** Шагов у одного владельца (кнопка, правило). */
  steps: 20,
  /** Вложенных шагов у «для каждой записи». */
  nested: 10,
  /** Записей, которые шаг меняет за одно нажатие: больше — понятный отказ,
   *  а не частичное выполнение (синхронная транзакция нажатия). */
  records: 100,
  /** Полей в одном шаге «Изменить поля» и данных окна перевода. */
  writes: 10,
  /** Источников людей в «Уведомить». */
  recipients: 10,
  /** Получателей одного уведомления после разворота источников. */
  people: 200,
  /** Длина текста уведомления/сообщения. */
  text: 1000,
  /** Глубина каскада «перевод → шаги цели» (только с отметкой «запускать»). */
  cascadeDepth: 3,
} as const;

/** «Какие записи» шага: субъект общей выборки (#635) + условия по записям
 *  (И). Квантора нет — шаг работает с каждой подошедшей записью. */
export const recordSelectionSchema = z.object({
  subject: conditionSubjectSchema,
  where: z.array(conditionPredicateSchema).max(CONDITION_LIMITS.predicates).default([]),
  /** Не трогать запись, из-за которой сработало: у кнопки — нажатая, у
   *  правила — запись события. «Прежние выданные закрыть» не должно
   *  закрывать ту, которую только что выдали. Не задано — трогать. */
  excludeHost: z.boolean().optional(),
});
export type RecordSelection = z.infer<typeof recordSelectionSchema>;

/** Условие «если» шага: общая выборка с квантором или формула (#635).
 *  Своего языка условий у шагов нет. */
export const stepConditionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('records'), query: conditionQuerySchema }),
  z.object({ kind: z.literal('formula'), formula: formulaNodeSchema }),
]);
export type StepCondition = z.infer<typeof stepConditionSchema>;

/** Значение, которое пишет шаг: готовое значение (null — очистить), формула,
 *  нажавший, текущая дата компании, ссылка на текущую запись или на задачу из предыдущего шага `create_tasks`. */
export const stepValueSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('value'), value: customFieldValueSchema.nullable() }),
  z.object({
    kind: z.literal('formula'),
    formula: formulaNodeSchema,
    /** Запись-источник формулы: текущая (`host`, по умолчанию) или запись-триггер (`trigger`, полезно внутри `for_each`). */
    source: z.enum(['host', 'trigger']).optional(),
  }),
  /** Нажавший кнопку (у правила — его владелец), #463. Только для полей-людей. */
  z.object({ kind: z.literal('actor') }),
  /** Текущая дата в часовом поясе компании (`YYYY-MM-DD`) на момент выполнения шага. */
  z.object({ kind: z.literal('today') }),
  /** UUID записи-хоста шага (папки, задачи, письма, проекта) — для полей-ссылок (#557). */
  z.object({ kind: z.literal('self_ref') }),
  /** UUID задачи, созданной предыдущим шагом `create_tasks` в этой же цепочке (#557). */
  z.object({ kind: z.literal('previous_step_record') }),
]);
export type StepValue = z.infer<typeof stepValueSchema>;

/** Системные поля, которые пишет шаг (кроме атрибутов `cf.<uuid>`): у
 *  задачи — срок и приоритет; ответственный и участники — отдельный шаг.
 *  У письма (#463) — срок, реквизиты резолюции и люди письма.
 *  У проекта (#856) — крайний срок (шифр и заказчик — кастомные поля). */
export const STEP_SYSTEM_FIELDS = [
  'deadline',
  'priority',
  'resolution',
  'executor',
  'resolver',
  'addressee',
  'endDate',
] as const;
export type StepSystemField = (typeof STEP_SYSTEM_FIELDS)[number];

/** Системные поля шага по категории записи-цели (#463, #856): чужое —
 *  `step_field_not_in_category`. Поля-люди — те, куда можно писать «нажавший». */
export const STEP_SYSTEM_FIELDS_BY_CATEGORY = {
  task: ['deadline', 'priority'],
  letter: ['deadline', 'resolution', 'executor', 'resolver', 'addressee'],
  project: ['endDate'],
} as const satisfies Record<ProcessCategory, readonly StepSystemField[]>;
export const STEP_PERSON_SYSTEM_FIELDS = [
  'executor',
  'resolver',
  'addressee',
] as const satisfies readonly StepSystemField[];
export const stepFieldKeySchema = z.union([z.enum(STEP_SYSTEM_FIELDS), customFieldKeySchema]);
export type StepFieldKey = z.infer<typeof stepFieldKeySchema>;

export const stepFieldWriteSchema = z.object({
  field: stepFieldKeySchema,
  value: stepValueSchema,
});
export type StepFieldWrite = z.infer<typeof stepFieldWriteSchema>;

/** Роль человека в записи-хозяине шага. */
export const stepRecordRoleSchema = z.enum(['creator', 'assignee', 'coexecutors', 'observers']);
export type StepRecordRole = z.infer<typeof stepRecordRoleSchema>;

/** Откуда шаг берёт людей — всегда в контексте записи-хозяина шага. */
export const stepPeopleSchema = z.discriminatedUnion('kind', [
  /** Конкретные сотрудники. */
  z.object({ kind: z.literal('users'), userIds: z.array(z.uuid()).max(50) }),
  /** Поле «Сотрудник(и)» записи (`cf.<uuid>`). */
  z.object({ kind: z.literal('field'), field: customFieldKeySchema }),
  /** Участники записи: постановщик, ответственный, соисполнители, наблюдатели. */
  z.object({ kind: z.literal('record'), role: stepRecordRoleSchema }),
  /** Руководство и участники проекта записи. */
  z.object({ kind: z.literal('project_role'), role: projectRoleSchema }),
  /** Именованная роль типа проекта — атрибут проекта типа «Сотрудник» (#38 п.13). */
  z.object({ kind: z.literal('project_type_role'), fieldId: z.uuid() }),
  /** Ближайший руководитель постановщика или ответственного. */
  z.object({ kind: z.literal('manager_of'), of: z.enum(['creator', 'assignee']) }),
  /** Люди роли записи по словарю её категории (#463): у письма — адресат,
   *  исполнитель письма, расписавший, наблюдатели, получатели ознакомления. */
  z.object({ kind: z.literal('role'), roles: z.array(workflowActorRoleSchema).min(1).max(10) }),
]);
export type StepPeople = z.infer<typeof stepPeopleSchema>;

/** Текст уведомления, сообщения, комментария или итога: готовый текст или формула (#632, #557). */
export const stepTextSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), text: z.string().max(STEP_LIMITS.text) }),
  z.object({
    kind: z.literal('formula'),
    formula: formulaNodeSchema,
    /** Запись-источник формулы: текущая (`host`, по умолчанию) или исходная запись-триггер (`trigger`). */
    source: z.enum(['host', 'trigger']).optional(),
  }),
]);
export type StepText = z.infer<typeof stepTextSchema>;

/** Куда переводит шаг: кнопка конкретного типа (записи других типов шаг не
 *  трогает) или «завершить с итогом» — любая кнопка в итоговый статус с этим
 *  итогом, устойчиво к разным маршрутам записей выборки. */
export const stepTransitionTargetSchema = z.discriminatedUnion('kind', [
  /** Пустые id — черновик редактора (тип или кнопка ещё не выбраны):
   *  публикация называет шаг пустым (`step_empty`). */
  z.object({
    kind: z.literal('button'),
    typeId: z.union([z.uuid(), z.literal('')]),
    transitionId: z.union([z.uuid(), z.literal('')]),
  }),
  z.object({ kind: z.literal('outcome'), outcome: stageOutcomeSchema }),
]);
export type StepTransitionTarget = z.infer<typeof stepTransitionTargetSchema>;

/** Общее у шагов каталога #634: устойчивый id (ссылки окна и
 *  происхождения, #436) и условие «если» (null — всегда). */
const stepBase = {
  id: z.string().min(1).max(64).optional(),
  condition: stepConditionSchema.nullable().default(null),
};

/** Изменить поля этой или связанной записи (родителя, по ссылке, выборки). */
const setFieldsStep = z.object({
  kind: z.literal('set_fields'),
  ...stepBase,
  target: recordSelectionSchema,
  writes: z.array(stepFieldWriteSchema).max(STEP_LIMITS.writes),
});

/** Сменить ответственного, добавить соисполнителей и наблюдателей. */
const setParticipantsStep = z.object({
  kind: z.literal('set_participants'),
  ...stepBase,
  target: recordSelectionSchema,
  /** Новый ответственный: первый человек источника; null — не менять. */
  assignee: stepPeopleSchema.nullable().default(null),
  coexecutors: stepPeopleSchema.nullable().default(null),
  observers: stepPeopleSchema.nullable().default(null),
});

/** Связать эту запись с записями выборки (вид связи и направление). */
const linkRecordsStep = z.object({
  kind: z.literal('link_records'),
  ...stepBase,
  target: recordSelectionSchema,
  relation: formulaRelationKindSchema,
  /** out — «эта → выборка», in — «выборка → эта». */
  direction: z.enum(['out', 'in']),
});

/** Перевести записи выборки по их кнопке; данные окна задаёт шаг. */
const transitionStep = z.object({
  kind: z.literal('transition'),
  ...stepBase,
  target: recordSelectionSchema,
  to: stepTransitionTargetSchema,
  /** Поля окна кнопки цели. */
  writes: z.array(stepFieldWriteSchema).max(STEP_LIMITS.writes).default([]),
  /** Комментарий окна (строка для обратной совместимости или `StepText` с формулой). */
  comment: z.union([z.string().max(2000), stepTextSchema]).default(''),
  /** Текст итога перевода задачи (заполняет `form.result.text`, #557). */
  result: stepTextSchema.optional(),
  /** Защита от каскада: по умолчанию перевод НЕ запускает шаги кнопки цели
   *  и правила по этому изменению; «запускать» — явная отметка. */
  runTargetSteps: z.boolean().default(false),
});

/** Уведомить людей. */
const notifyStep = z.object({
  kind: z.literal('notify'),
  ...stepBase,
  recipients: z.array(stepPeopleSchema).max(STEP_LIMITS.recipients),
  text: stepTextSchema,
});

/** Написать сообщение в чат записи или канал проекта. */
const postMessageStep = z.object({
  kind: z.literal('post_message'),
  ...stepBase,
  to: z.enum(['record_chat', 'project_channel']),
  text: stepTextSchema,
  /** Приложить к сообщению итог «записи события» (#463): у правил на
   *  «созданная задача получила итог» — блок «Задача «…»: итог» со ссылкой.
   *  Без записи события — ошибка публикации `step_event_record_unavailable`. */
  attach: z.enum(['none', 'event_result']).optional(),
});

/** Присвоить номер (#55 Р1/O8 → #630 Р4): письмо (без `fieldId`) берёт
 *  серию из `config.numbering` типа и пишет рег-поля; задача указывает
 *  counter-поле `fieldId` — номер пишется в поле той же транзакцией. Номер
 *  выдаётся ДО смены статуса (откат перехода не сдвигает счётчик) — поэтому
 *  условия «если» у шага нет. */
const assignNumberStep = z.object({
  kind: z.literal('assign_number'),
  id: stepBase.id,
  fieldId: z.uuid().optional(),
});

/** Ветвление перехода: если условие выполнено, цель подменяется стадией
 *  `toStageId` — утверждение пропускается. `creator_is_assignee` — правило
 *  по полям; `approver_is_actor` — по актору (#430, ADR-0025 п.2). Решает
 *  цель ДО смены статуса; у действия смысла нет. docId: цель может быть
 *  новой стадией черновика `new:*`. */
const routeIfStep = z.object({
  kind: z.literal('route_if'),
  id: stepBase.id,
  when: z.enum(['creator_is_assignee', 'approver_is_actor']),
  toStageId: docIdSchema,
});

/** УСТАРЕВШИЙ (#378): ветвление по флагу «принять после завершения»;
 *  остаётся только в архивных переходах — новые маршруты его не несут. */
const legacyRouteStep = z.object({
  kind: z.literal('route_if_accept_required'),
  stageCode: z.string().min(1),
});

/** Где появится задача, созданная по шаблону (#436). Проект — всегда проект
 *  исходной записи; у записи без проекта — без проекта, если тип это
 *  разрешает (#665). */
export const createTasksPlaceSchema = z.discriminatedUnion('kind', [
  /** Папка исходной записи (корень проекта, если у неё папки нет). */
  z.object({ kind: z.literal('same_folder') }),
  /** Папка, которую нажавший выбирает в окне кнопки. */
  z.object({ kind: z.literal('window_folder') }),
  /** Папка из поля-ссылки исходной записи. */
  z.object({ kind: z.literal('ref_field'), field: customFieldKeySchema }),
  z.object({ kind: z.literal('project_root') }),
  /** Подзадача исходной задачи. */
  z.object({ kind: z.literal('subtask') }),
  /** Задача рядом (в папке исходной) со связью к исходной записи. */
  z.object({
    kind: z.literal('related'),
    relation: z.enum(['relates', 'blocks', 'precedes', 'duplicates']),
  }),
]);
export type CreateTasksPlace = z.infer<typeof createTasksPlaceSchema>;

/** Откуда галочки режима «по задаче на каждое отмеченное» (#436): значения
 *  поля исходной записи (Сотрудник(и), Список, ссылки) или подразделения. */
export const createTasksPickSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('field'), field: customFieldKeySchema }),
  /** Подразделения — те, что настройщик перечислил в шаге (смежники этой
   *  работы), а не вся оргструктура: корень и чужие ветки в окне не нужны. */
  z.object({ kind: z.literal('departments'), ids: z.array(z.uuid()).max(50) }),
  /** Сотрудники, которых нажавший отмечает в окне (#463, «Расписать
   *  сразу»): любой действующий сотрудник; значение — id сотрудника. Только
   *  у кнопки с окном. */
  z.object({ kind: z.literal('employees') }),
]);
export type CreateTasksPickSource = z.infer<typeof createTasksPickSourceSchema>;

export const createTasksModeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('single') }),
  z.object({ kind: z.literal('per_value'), source: createTasksPickSourceSchema }),
  /** Строки в окне (#463, «Расписать сразу»): нажавший пишет поручения
   *  строками — название, исполнитель, срок; по задаче на строку, значения
   *  шаблона — умолчания. Только у кнопки с окном. */
  z.object({ kind: z.literal('rows') }),
]);
export type CreateTasksMode = z.infer<typeof createTasksModeSchema>;

/** Создать задачи по шаблону типа (#436): шаблон несёт тип, название,
 *  поля, исполнителя и срок; шаг — место, режим и защиту от повтора
 *  («пока созданное этой кнопкой из этой записи не закрыто — не срабатывает»,
 *  по умолчанию включена). Id шага обязателен: на нём держится происхождение. */
const createTasksStep = z.object({
  kind: z.literal('create_tasks'),
  id: z.string().min(1).max(64),
  condition: stepBase.condition,
  templateId: z.union([z.uuid(), z.literal('')]),
  place: createTasksPlaceSchema,
  mode: createTasksModeSchema,
  untilClosed: z.boolean().default(true),
  /** Нажавший дозаполняет форму создания типа шаблона прямо в окне кнопки
   *  (#463, «+ Поручение»): название, описание, исполнитель, соисполнители,
   *  наблюдатели, срок, атрибуты — по форме типа, предзаполненной шаблоном.
   *  Только режим «одна задача» у кнопки с окном. */
  form: z.boolean().optional(),
});

/** Область поиска строк реестра в шагах изменения/удаления (#636):
 *  - `self` — строки, созданные этой записью;
 *  - `ref_field` — строка из атрибута-ссылки этой записи (без ручного ID);
 *  - `folder` / `project` / `all` — строки в папке, проекте или во всём реестре. */
export const registryRowStepScopeSchema = z.enum(['self', 'ref_field', 'folder', 'project', 'all']);
export type RegistryRowStepScope = z.infer<typeof registryRowStepScopeSchema>;

/** Оператор условия отбора строки реестра по колонке в шагах процессов (#636). */
export const registryRowFilterOpSchema = z.enum([
  'eq',
  'ne',
  'gt',
  'gte',
  'lt',
  'lte',
  'contains',
  'not_contains',
  'filled',
  'not_filled',
]);
export type RegistryRowFilterOp = z.infer<typeof registryRowFilterOpSchema>;

/** Одно условие отбора строки реестра: колонка, оператор и динамическое значение
 *  (константа, формула от текущей записи или нажавший кнопку). */
export const registryRowFilterSchema = z.object({
  field: customFieldKeySchema,
  op: registryRowFilterOpSchema,
  value: stepValueSchema.optional(),
});
export type RegistryRowFilter = z.infer<typeof registryRowFilterSchema>;

/** Добавить строку в реестр (#636): контекст (проект, папка, задача/письмо,
 *  автор, время) проставляет система автоматически; счётчик-номер выдаётся при добавлении.
 *  Опционально `saveToField` сохраняет ссылку на созданную строку в атрибут-ссылку этой записи. */
const addRegistryRowStep = z.object({
  kind: z.literal('add_registry_row'),
  ...stepBase,
  registryId: z.union([z.uuid(), z.literal('')]),
  writes: z.array(stepFieldWriteSchema).max(STEP_LIMITS.writes).default([]),
  saveToField: customFieldKeySchema.nullable().optional(),
  /** Куда писать ссылку `saveToField`: в запись-хост (`host`, по умолчанию) или в задачу предыдущего шага `create_tasks` (#557). */
  saveTarget: z.enum(['host', 'last_created_task']).optional(),
  /** Показать редактируемые колонки формы реестра в окне нажатия (`TransitionFormInput.steps[stepId].registryFields`, #557). */
  form: z.boolean().optional(),
});

/** Изменить найденную строку реестра (#636): поиск по ссылке из поля записи или
 *  по рамке (`self` / `folder` / `project` / `all`) и динамическим условиям `where`. */
const updateRegistryRowStep = z.object({
  kind: z.literal('update_registry_row'),
  ...stepBase,
  registryId: z.union([z.uuid(), z.literal('')]),
  scope: registryRowStepScopeSchema.default('self'),
  refField: customFieldKeySchema.nullable().optional(),
  where: z.array(registryRowFilterSchema).max(CONDITION_LIMITS.predicates).default([]),
  match: z.enum(['latest', 'all']).default('latest'),
  writes: z.array(stepFieldWriteSchema).max(STEP_LIMITS.writes).default([]),
});

/** Удалить найденную строку реестра (#636): те же способы отбора без ручного ID. */
const deleteRegistryRowStep = z.object({
  kind: z.literal('delete_registry_row'),
  ...stepBase,
  registryId: z.union([z.uuid(), z.literal('')]),
  scope: registryRowStepScopeSchema.default('self'),
  refField: customFieldKeySchema.nullable().optional(),
  where: z.array(registryRowFilterSchema).max(CONDITION_LIMITS.predicates).default([]),
  match: z.enum(['latest', 'all']).default('latest'),
});

/** Создать папки по дереву проекта из ввода элемента «Состав проекта» (#468 п.7). */
const createFoldersFromTreeStep = z.object({
  kind: z.literal('create_folders_from_tree'),
  ...stepBase,
});

/** Шаги, которые можно вложить в «для каждой записи»: хозяином вложенного
 *  шага становится запись выборки («эта запись» = текущая запись цикла). */
export const workflowNestedStepSchema = z.discriminatedUnion('kind', [
  setFieldsStep,
  setParticipantsStep,
  linkRecordsStep,
  transitionStep,
  notifyStep,
  postMessageStep,
  createTasksStep,
  createFoldersFromTreeStep,
  addRegistryRowStep,
  updateRegistryRowStep,
  deleteRegistryRowStep,
]);
export type WorkflowNestedStep = z.infer<typeof workflowNestedStepSchema>;

/** Выполнить вложенные шаги для каждой записи выборки. */
const forEachStep = z.object({
  kind: z.literal('for_each'),
  ...stepBase,
  target: recordSelectionSchema,
  steps: z.array(workflowNestedStepSchema).max(STEP_LIMITS.nested),
});

export const workflowStepSchema = z.discriminatedUnion('kind', [
  legacyRouteStep,
  routeIfStep,
  assignNumberStep,
  setFieldsStep,
  setParticipantsStep,
  linkRecordsStep,
  transitionStep,
  forEachStep,
  notifyStep,
  postMessageStep,
  createTasksStep,
  createFoldersFromTreeStep,
  addRegistryRowStep,
  updateRegistryRowStep,
  deleteRegistryRowStep,
]);
export type WorkflowStep = z.infer<typeof workflowStepSchema>;
export type WorkflowStepKind = WorkflowStep['kind'];

/** Шаги каталога #634/#636, исполняемые после применения нажатия (по порядку). */
export const CATALOG_STEP_KINDS = [
  'set_fields',
  'set_participants',
  'link_records',
  'transition',
  'for_each',
  'notify',
  'post_message',
  'create_tasks',
  'create_folders_from_tree',
  'add_registry_row',
  'update_registry_row',
  'delete_registry_row',
] as const satisfies readonly WorkflowStepKind[];
export type CatalogStepKind = (typeof CATALOG_STEP_KINDS)[number];
export type CatalogStep = Extract<WorkflowStep, { kind: CatalogStepKind }>;

export function isCatalogStep(step: WorkflowStep): step is CatalogStep {
  return (CATALOG_STEP_KINDS as readonly string[]).includes(step.kind);
}

/** Шаги, допустимые в маршруте категории: у письма нет участников-ролей
 *  задачи и связей задач. Ветвление — только у перехода задачи. */
export const WORKFLOW_STEPS_BY_CATEGORY = {
  task: [
    'route_if_accept_required',
    'route_if',
    'assign_number',
    'set_fields',
    'set_participants',
    'link_records',
    'transition',
    'for_each',
    'notify',
    'post_message',
    'create_tasks',
    'add_registry_row',
    'update_registry_row',
    'delete_registry_row',
  ],
  letter: [
    'assign_number',
    'set_fields',
    'transition',
    'for_each',
    'notify',
    'post_message',
    'create_tasks',
    'add_registry_row',
    'update_registry_row',
    'delete_registry_row',
  ],
  project: [
    'assign_number',
    'set_fields',
    'transition',
    'for_each',
    'notify',
    'post_message',
    'create_tasks',
    'create_folders_from_tree',
    'add_registry_row',
    'update_registry_row',
    'delete_registry_row',
  ],
} as const satisfies Record<ProcessCategory, readonly WorkflowStepKind[]>;

/** Шаги, которые есть только у перехода (решают цель до смены статуса). */
export const TRANSITION_ONLY_STEP_KINDS = [
  'route_if',
  'route_if_accept_required',
] as const satisfies readonly WorkflowStepKind[];

// Метка автоматического выполнения вынесена в отдельный примитив без циклов импортов.
export { automationViaSchema, type AutomationVia } from './automation-via.schemas.js';

/** Причина отказа шага при нажатии (`WORKFLOW_STEP_FAILED`, details): номер
 *  и вид шага, причина и (если видна нажавшему) запись, на которой упал. */
export const stepFailureReasonSchema = z.enum([
  /** Выборка шага больше STEP_LIMITS.records. */
  'too_many_records',
  /** У записи нет кнопки в нужный статус из текущего. */
  'no_transition',
  /** Кнопка цели не прошла проверку (причины — `blockedBy`). */
  'blocked',
  /** Окно кнопки цели требует данных, которых шаг не задаёт. */
  'window_incomplete',
  /** Значение не подходит полю (тип, формула, закреплено, нет у типа). */
  'field_invalid',
  /** Формула шага не посчиталась. */
  'formula_error',
  /** Источник людей пуст (ответственного назначить некому). */
  'people_empty',
  /** Связь с собой или запись не подходит виду шага. */
  'record_unsupported',
  /** Каскад «перевод → шаги цели» глубже STEP_LIMITS.cascadeDepth. */
  'cascade_too_deep',
  /** Созданное этой кнопкой из этой записи ещё не закрыто (#436). */
  'still_open',
  /** Шаблон задачи удалён или в архиве (#436). */
  'template_missing',
  /** Окно дозаполнения не заполнено: ничего не отмечено, нет исполнителя или папки (#436). */
  'step_input_missing',
  /** Тип задачи не разрешён в этом месте проекта (#665). */
  'type_not_allowed',
]);
export type StepFailureReason = z.infer<typeof stepFailureReasonSchema>;

export const stepFailureDetailsSchema = z.object({
  /** 1-based номер шага в списке кнопки (вложенный — `index.nested`). */
  step: z.string(),
  stepKind: z.string(),
  reason: stepFailureReasonSchema,
  /** Запись, на которой упал шаг, — только если нажавший её видит. */
  record: z
    .object({
      id: z.uuid(),
      entityKind: z.enum(['task', 'letter', 'project', 'node', 'registry_row']),
      name: z.string(),
    })
    .nullable(),
  /** Невидимая нажавшему запись — без имени. */
  hiddenRecord: z.boolean(),
  /** Текст причины цели (например, причина проверки её кнопки). */
  detail: z.string().optional(),
});
export type StepFailureDetails = z.infer<typeof stepFailureDetailsSchema>;
