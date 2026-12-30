import { z } from 'zod';

import {
  customFieldValuesInputSchema,
  customFieldValuesPatchSchema,
  customFieldValuesSchema,
} from '../custom-fields/custom-field-values.js';
import { customFieldRefSchema } from '../custom-fields/custom-field-refs.js';
import { customFieldFormulasSchema } from '../custom-fields/formula-api.schemas.js';
import { userRefSchema } from '../directory/user-ref.schema.js';
import { taskAwaitingSchema } from './task-awaiting.schemas.js';
export {
  taskAwaitingEntryStateSchema,
  taskAwaitingMemberSchema,
  taskAwaitingModeSchema,
  taskAwaitingSchema,
  type TaskAwaitingEntryState,
  type TaskAwaitingMember,
  type TaskAwaitingMode,
  type TaskAwaitingSummary,
} from './task-awaiting.schemas.js';
import { lockReasonSchema, taskFieldLockSchema } from '../forms/field-lock.js';
import { filterTreeQueryParam } from '../lists/filter-query.schemas.js';
import {
  jsonQueryParam,
  LIST_VIEW_LIMITS,
  listFilterSchema,
  listGroupSchema,
  listSortSchema,
  listTotalSchema,
} from '../lists/list-view.schemas.js';
import { cursorQuerySchema } from '../pagination/paginated.schema.js';
import { projectRefSchema } from '../projects/project.schemas.js';
import { pressRoundViewSchema } from '../workflows/press.js';
import { processTypeRefSchema } from '../workflows/process-type.schemas.js';
import { taskCardLayoutSchema } from '../workflows/process-type-config.js';
import { workflowTransitionSchema } from '../workflows/workflow.schemas.js';
import { taskAttachmentSchema } from './task-attachment.schemas.js';
import { taskResultSchema } from './task-result.schemas.js';
import {
  stageColorSchema,
  taskSystemStateSchema,
} from '../workflows/workflow-primitives.schemas.js';
import {
  TASK_TITLE_MAX_LENGTH,
  taskListModeSchema,
  taskNodeRefSchema,
  taskPrimaryActionSchema,
  taskStageSchema,
  unreadBucketsSchema,
} from './task-board.schemas.js';

export * from './task-board.schemas.js';

/**
 * Контракты модуля задач (tasks.Task). Системное состояние — скрытое (I15),
 * видимые стадии — из статус-схемы (WorkflowStage); в MVP — одна схема по умолчанию.
 */

// Примитивы палитры и состояний живут в workflow-primitives (общие для
// схем задач, типов и документов маршрута) — переэкспорт для потребителей.
export { stageColorSchema, taskSystemStateSchema };
export type { StageColor, TaskSystemState } from '../workflows/workflow-primitives.schemas.js';

export const taskPrioritySchema = z.enum(['low', 'normal', 'high', 'urgent']);
export type TaskPriority = z.infer<typeof taskPrioritySchema>;

export const taskSourceSchema = z.enum(['manual', 'chat_message', 'letter']);
export type TaskSource = z.infer<typeof taskSourceSchema>;

/** Ссылка на задачу (для связей из других модулей — чат задачи и пр.). */
export const taskRefSchema = z.object({
  id: z.uuid(),
  number: z.number().int().min(1),
  title: z.string().min(1),
  /** Тип, ответственный, срок и стадия задачи для списков чатов и связей (#1407, #1510, #1965). */
  type: processTypeRefSchema.optional(),
  assignee: userRefSchema.nullable().optional(),
  dueDate: z.string().nullable().optional(),
  stageName: z.string().nullable().optional(),
  stage: taskStageSchema.optional(),
});

export type TaskRef = z.infer<typeof taskRefSchema>;

export const taskListItemSchema = z.object({
  id: z.uuid(),
  number: z.number().int().min(1),
  title: z.string().min(1),
  /** Тип процесса (ADR-0020/0024); категория задачи. */
  type: processTypeRefSchema,
  stage: taskStageSchema,
  /** Размещение на личной доске «Мой план» текущего пользователя
   *  (TaskPersonalPlacement, ADR-0008); null — ещё не раскладывалась. */
  personalStageId: z.uuid().nullable(),
  priority: taskPrioritySchema,
  deadline: z.iso.datetime().nullable(),
  creator: userRefSchema,
  assignee: userRefSchema.nullable(),
  /** Соисполнители (TaskParticipant role=coexecutor). */
  participants: z.array(userRefSchema),
  /** Наблюдатели (TaskParticipant role=observer) для карточек канбана и списков. */
  observers: z.array(userRefSchema).optional(),
  project: projectRefSchema.nullable(),
  /** Родительская задача (вложенность: граф уровней в списке). */
  parentId: z.uuid().nullable(),
  /** Номер видимой родительской задачи (чтобы плашка «↳ Подзадача · №» работала и когда родитель вне текущего вида доски). */
  parentNumber: z.number().int().min(1).nullable().optional(),
  /** Название видимой родительской задачи для подсказки на канбане, когда сам родитель за кадром. */
  parentTitle: z.string().nullable().optional(),
  /** Название текущей стадии родительской задачи для подсказки на канбане. */
  parentStageName: z.string().nullable().optional(),
  /** Узел структуры проекта (дерево #467, ADR-0030); null — вне структуры
   *  (секция «Без узла»). Меняется только в дереве проекта, не в карточке. */
  nodeId: z.uuid().nullable(),
  /** Трудозатраты суммарно, минуты (I14). */
  spentMinutes: z.number().int().min(0),
  /** Плановое время задачи, минуты; null — не задано. Своё значение задачи,
   *  не агрегат поддерева (агрегаты узлов — `ProjectNodeRollup`). */
  plannedMinutes: z.number().int().min(0).nullable(),
  commentsCount: z.number().int().min(0),
  /** Количество непрочитанных текущим пользователем сообщений в чате задачи (#2028). */
  unreadCommentsCount: z.number().int().min(0).optional(),
  /** Разбивка непрочитанных сообщений чата задачи по 4 уровням важности (#2068). */
  unreadCommentsBuckets: unreadBucketsSchema.optional(),
  /** Количество живых файлов карточки (`scope = 'card'`, `detachedAt = null`) для счётчика на канбане. */
  attachmentsCount: z.number().int().min(0).optional(),
  checklistDone: z.number().int().min(0),
  checklistTotal: z.number().int().min(0),
  source: taskSourceSchema,
  /** Значения кастомных полей по id определения (#431, ADR-0029). */
  customFields: customFieldValuesSchema,
  /** Ссылки для показа значений в списках (#632, Р9): строки списков несут
   *  имена/цвета, чтобы атрибутные колонки показывали список/ссылку без
   *  запроса детали. Производное — старые моки могут не присылать. */
  customFieldRefs: z.array(customFieldRefSchema).optional(),
  /** Формульные ячейки (#632): своя формула/формула типа и ошибка. Поле
   *  производное — старые моки/клиенты могут его не присылать (пусто =
   *  формул нет). */
  customFieldFormulas: customFieldFormulasSchema.optional(),
  /** «Кто решил» (#435): автор последнего решения по журналу переходов
   *  (переход/кнопка/отметка сбора человеком); null — решений людьми ещё
   *  не было. Производное — присутствует в списках с расширением. */
  decidedBy: userRefSchema.nullable().optional(),
  /** «Когда решили» (#435): момент того же решения. */
  decidedAt: z.iso.datetime().nullable().optional(),
  /** Главная кнопка-действие текущего пользователя для карточки канбана (#438). */
  primaryAction: taskPrimaryActionSchema.nullable().optional(),
  /** Сводка ожидающих решения по текущему шагу процесса (#2018). */
  awaiting: taskAwaitingSchema.nullable().optional(),
  updatedAt: z.iso.datetime(),
});

export type TaskListItem = z.infer<typeof taskListItemSchema>;

export const checklistItemSchema = z.object({
  id: z.uuid(),
  text: z.string().min(1),
  done: z.boolean(),
});

export type ChecklistItem = z.infer<typeof checklistItemSchema>;

/** Узел доменной цепочки сущности (Письмо → Резолюция → Поручение → Задача). */
export const taskChainNodeSchema = z.object({
  kind: z.enum(['letter', 'resolution', 'instruction', 'task', 'chat_message']),
  /** Человекочитаемый ключ узла (Вх-2026/118, ПП-57, № 105). */
  ref: z.string().min(1),
  /** Короткое содержание узла. */
  label: z.string().min(1),
  /** Статус узла, если есть («Согласовано»). */
  state: z.string().optional(),
  /** Сущность для перехода по клику (письмо, чат). */
  entityId: z.uuid().optional(),
});

export type TaskChainNode = z.infer<typeof taskChainNodeSchema>;

/** Что текущий пользователь может делать с задачей (сервер — истина, I8;
 *  UI прячет недоступные действия). */
export const taskAccessSchema = z.object({
  /** Правка основных полей («шапки»: название, описание, срок, приоритет, план, проект). */
  canEdit: z.boolean(),
  /** Правка кастомных полей (атрибутов) карточки задачи (#1961). */
  canEditCustomFields: z.boolean(),
  /** Смена ответственного (переназначение или делегирование исполнителем, #1961). */
  canDelegate: z.boolean(),
  /** Делегирование исполнителем: при смене ответственного актор автоматически станет наблюдателем (#1961). */
  delegateAsObserver: z.boolean(),
  /** Добавление и снятие соисполнителей и наблюдателей. */
  canManageParticipants: z.boolean(),
  /** Запись времени и таймер. */
  canLogTime: z.boolean(),
  /** Добавление, правка и удаление пунктов чек-листа (#1961). */
  canEditChecklist: z.boolean(),
  /** Отметка пунктов чек-листа и работа с итогами (соисполнители — тоже). */
  canCheck: z.boolean(),
  /** Создание подзадач и перепривязка родителя (включая соисполнителей, #1961). */
  canCreateSubtask: z.boolean(),
  canDelete: z.boolean(),
  /** Загрузка файлов в задачу и правка в ONLYOFFICE (постановщик, ответственный, соисполнители, руководство, админ; в закрытой задаче — false; #495). */
  canUploadAttachments: z.boolean(),
  /** Удаление любого файла задачи (постановщик, ответственный, руководство, админ; в закрытой задаче — false; #495). */
  canDeleteAnyAttachment: z.boolean(),
});
export type TaskAccess = z.infer<typeof taskAccessSchema>;

export {
  taskResultCreateBodySchema,
  taskResultDeleteResponseSchema,
  taskResultFileSchema,
  taskResultSchema,
  taskResultUpdateBodySchema,
  type TaskResult,
  type TaskResultCreateBody,
  type TaskResultDeleteResponse,
  type TaskResultFile,
  type TaskResultUpdateBody,
} from './task-result.schemas.js';

export const taskDetailSchema = taskListItemSchema.extend({
  description: z.string(),
  observers: z.array(userRefSchema),
  checklist: z.array(checklistItemSchema),
  subtasks: z.array(taskListItemSchema),
  /** Доменная цепочка происхождения; последний узел — текущая задача. */
  chain: z.array(taskChainNodeSchema),
  /** Маршрут типа задачи — «Схема маршрута» в карточке (#378). */
  workflowId: z.uuid(),
  /** УСТАРЕВШЕЕ (#378): утверждение — статус маршрута, флаг не используется;
   *  поле в выдаче живёт до контракта #383 (колонка в БД остаётся). */
  acceptRequired: z.boolean(),
  result: taskResultSchema.nullable(),
  /** Общее количество живых итогов задачи (#1848 — кнопка «Показать ещё N результатов» без лишнего запроса). */
  resultsCount: z.number().int().min(0).default(0),
  completedAt: z.iso.datetime().nullable(),
  access: taskAccessSchema,
  /** Ссылки для показа значений кастомных полей (Р6): имя/аватар/архив. */
  customFieldRefs: z.array(customFieldRefSchema),
  /** Состав карточки по типу (#432): скрытые блоки, названия ролей и
   *  обязательные при создании поля. Собирает сервер — работает и для типа,
   *  невидимого зрителю. */
  layout: taskCardLayoutSchema,
  /** Закреплённые поля (#496, Р10): только ключи текущего типа; `canEdit`
   *  считает сервер. Список и канбан замков не несут — отказ 422 тостом. */
  fieldLocks: z.array(taskFieldLockSchema).max(40),
  /** Поля «только чтение» на текущем статусе маршрута (системные ключи и `cf.<uuid>`, #557). */
  stageReadOnlyKeys: z.array(z.string()).max(60).optional(),
  nodeRef: taskNodeRefSchema.nullable().optional(),
  nodePath: z.array(taskNodeRefSchema).max(10).optional(),
  /** Активный/последний раунд сбора отметок (#434): прогресс, моя отметка,
   *  права и настройка. null/нет — сбора нет. */
  press: pressRoundViewSchema.nullable().optional(),
  /** Вложения карточки задачи (#495; макс 20; в списках не отдаётся). */
  attachments: z.array(taskAttachmentSchema).default([]),
  /** ID участников задачи (постановщик, ответственный, соисполнители, наблюдатели),
   *  привлечённых вне закрытого проекта — для информационной плашки в карточке (#1794). */
  externalParticipantIds: z.array(z.uuid()).optional(),
  createdAt: z.iso.datetime(),
});

export type TaskDetail = z.infer<typeof taskDetailSchema>;

/** Ответ коллективного нажатия (#434): новый раунд, карточка и кнопки —
 *  как ответ перехода; после кворума переход уже выполнен сервером. */
export const pressExecuteResultSchema = z.object({
  press: pressRoundViewSchema.nullable(),
  task: taskDetailSchema,
  transitions: z.array(workflowTransitionSchema),
});
export type PressExecuteResult = z.infer<typeof pressExecuteResultSchema>;

export const createSubtaskBodySchema = z.object({
  title: z.string().trim().min(1).max(TASK_TITLE_MAX_LENGTH),
  assigneeId: z.uuid().optional(),
  deadline: z.iso.datetime().optional(),
  /** Узел структуры (#467): без явного значения подзадача наследует узел
   *  родителя — отдельного шага выбора узла в окне подзадачи нет. */
  nodeId: z.uuid().optional(),
});

export type CreateSubtaskBody = z.infer<typeof createSubtaskBodySchema>;

/** Создание задачи: из колонки доски (плюсик в шапке — название + колонка
 *  одной из осей), из ЭКСПРЕСС-ФОРМЫ (вердикт владельца 15.09.2026, модель
 *  Битрикс24) и из сообщения чата («Создать задачу»: source + sourceId). Колонка
 *  не обязательна: без неё задача встаёт в начальную стадию маршрута своего
 *  типа (задача без проекта и доски — обычный случай). projectId —
 *  необязательная привязка к проекту. */
export const createTaskBodySchema = z.object({
  /** Название задачи; может быть пустым/опущено, только если у формы создания
   *  типа включено `hideTitle` (#437) — иначе отклоняется политикой создания. */
  title: z.string().trim().max(TASK_TITLE_MAX_LENGTH).optional().default(''),
  personalStageId: z.uuid().optional(),
  stageId: z.uuid().optional(),
  projectId: z.uuid().optional(),
  /** Узел структуры проекта («+ задача» на узле дерева, #467): задача
   *  создаётся сразу в узле (валидация принадлежности проекту — read-порт). */
  nodeId: z.uuid().optional(),
  /** Тип задачи; по умолчанию — системный «Задача». */
  typeId: z.uuid().optional(),
  parentId: z.uuid().optional(),
  /** Экспресс-форма (все поля опциональны — канбан-плюсик их не шлёт). */
  description: z.string().trim().max(5000).optional(),
  /** Ответственный; по умолчанию — постановщик. */
  assigneeId: z.uuid().optional(),
  coexecutorIds: z.array(z.uuid()).max(50).optional(),
  observerIds: z.array(z.uuid()).max(50).optional(),
  priority: taskPrioritySchema.optional(),
  deadline: z.iso.datetime().optional(),
  plannedMinutes: z.number().int().min(1).max(100_000).optional(),
  /** Пункты чек-листа текстами; на детали задачи разворачиваются в
   *  ChecklistItem[]. */
  checklist: z.array(z.string().trim().min(1).max(300)).max(100).optional(),
  /** Происхождение «Создать задачу» из сообщения чата: id сообщения (дедуп —
   *  одна задача на сообщение). Поручения из писем создаёт обработчик
   *  события корреспонденции, не клиент. */
  sourceMessageId: z.uuid().optional(),
  /** Значения кастомных полей области задачи; умолчания подставляет сервер.
   *  Значения counter-полей отбрасываются молча (номер выдаёт процесс, #630). */
  customFields: customFieldValuesInputSchema.optional(),
  /** Человек подтвердил номер «при создании» с пустым полем в виде номера
   *  (#630, окно после 409 NUMBER_SEGMENT_EMPTY). */
  confirmEmptyNumberParts: z.literal(true).optional(),
});

export type CreateTaskBody = z.infer<typeof createTaskBodySchema>;

/** Добавление пункта чек-листа в карточке задачи. */
export const checklistItemCreateBodySchema = z.object({
  text: z.string().trim().min(1).max(300),
});

export type ChecklistItemCreateBody = z.infer<typeof checklistItemCreateBodySchema>;

/** Обновление пункта чек-листа (отметка выполнения / правка текста /
 *  перестановка: index — новая позиция в списке). */
export const checklistItemUpdateBodySchema = z
  .object({
    done: z.boolean().optional(),
    text: z.string().trim().min(1).max(300).optional(),
    index: z.number().int().min(0).max(2_147_483_647).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'empty update' });

export type ChecklistItemUpdateBody = z.infer<typeof checklistItemUpdateBodySchema>;

/** DTO обновления задачи. Перенос между стадиями (канбан, drag-and-drop) —
 *  глобальной оси (stageId: попытка ПЕРЕХОДА маршрута — нет перехода или не
 *  пройден гейт → 409 WORKFLOW_TRANSITION_NOT_ALLOWED / WORKFLOW_TRANSITION_BLOCKED)
 *  или личной (personalStageId, «Мой план»: колонка другого системного
 *  состояния = переход в стадию этого состояния). index — позиция внутри
 *  целевой колонки (порядок persistится). Поля карточки — правка (права:
 *  постановщик, ответственный, task.manage_any). null — очистить поле. */
export const taskUpdateBodySchema = z
  .object({
    stageId: z.uuid().optional(),
    personalStageId: z.uuid().optional(),
    index: z.number().int().min(0).max(2_147_483_647).optional(),
    title: z.string().trim().min(1).max(TASK_TITLE_MAX_LENGTH).optional(),
    description: z.string().trim().max(5000).optional(),
    priority: taskPrioritySchema.optional(),
    deadline: z.iso.datetime().nullable().optional(),
    plannedMinutes: z.number().int().min(1).max(100_000).nullable().optional(),
    assigneeId: z.uuid().optional(),
    parentId: z.uuid().nullable().optional(),
    /** Перенос задачи в другой проект (или из проекта — null; #52): сервер
     *  проверяет видимость проекта актёру, состав секретного и архивность. */
    projectId: z.uuid().nullable().optional(),
    /** Перенос задачи в узел структуры проекта (или из структуры — null;
     *  #467): узел обязан принадлежать проекту задачи; смена projectId
     *  обнуляет узел. Поля «Узел» в карточке нет — перенос живёт в дереве. */
    nodeId: z.uuid().nullable().optional(),
    /** Патч значений кастомных полей: `null` — очистить поле (#431). */
    customFields: customFieldValuesPatchSchema.optional(),
    /** Причина правки закреплённого поля (#496, Р4): постановщик или право
     *  `task.edit_locked`; без изменения закреплённых ключей игнорируется. */
    lockReason: lockReasonSchema.optional(),
  })
  .refine((v) => Object.keys(v).some((k) => k !== 'index' && k !== 'lockReason'), {
    message: 'empty update',
  });

export type TaskUpdateBody = z.infer<typeof taskUpdateBodySchema>;

/** Ответ кнопки маршрута: строка задачи + НОВЫЕ кнопки нажавшего (панель
 *  процесса обновляется одним ходом, без повторного GET /transitions). */
export const executeTransitionResultSchema = z.object({
  task: taskListItemSchema,
  transitions: z.array(workflowTransitionSchema),
  /** Номера, выданные пост-действиями «Присвоить номер» этого нажатия
   *  (#630): тост «Присвоены номера: Изм. 3 · 1042». Только НОВЫЕ — поле, где
   *  номер уже был, кнопка не меняет и сюда не попадает. Отсутствует у
   *  переходов без выдачи. */
  assignedNumbers: z.array(z.object({ fieldId: z.uuid(), display: z.string().min(1) })).optional(),
});

export type ExecuteTransitionResult = z.infer<typeof executeTransitionResultSchema>;

/** `POST /tasks/:id/type` — смена типа задачи. Если текущего статуса нет в
 *  новом маршруте — обязателен `stageId` (куда встать; подсказка дефолта —
 *  первый живой статус того же этапа, иначе начальный). Тип чужой категории
 *  (письмо) сервер отвергает: 404 — сущность другого модуля. */
export const changeTaskTypeBodySchema = z.object({
  typeId: z.uuid(),
  stageId: z.uuid().optional(),
  /** Номер при смене типа на тип с «при создании» (#630, вердикт 08.11):
   *  подтверждение пустого поля в виде номера (после 409 NUMBER_SEGMENT_EMPTY). */
  confirmEmptyNumberParts: z.literal(true).optional(),
});
export type ChangeTaskTypeBody = z.infer<typeof changeTaskTypeBodySchema>;

/** Связь задачи (поле «Отношения», вкладка «Связи» навигатора ветки):
 *  relates — связана, blocks — блокирует, precedes — предшествует
 *  (finish-to-start, задел «порядка» ступени 2), duplicates — дублирует. */
export const taskRelationKindSchema = z.enum(['relates', 'blocks', 'precedes', 'duplicates']);
export type TaskRelationKind = z.infer<typeof taskRelationKindSchema>;

export const taskRelationSchema = z.object({
  id: z.uuid(),
  kind: taskRelationKindSchema,
  /** Связанная задача (на другом конце связи). */
  task: taskRefSchema,
  /** out — связь из этой задачи; in — из связанной в эту. */
  direction: z.enum(['out', 'in']),
});
export type TaskRelation = z.infer<typeof taskRelationSchema>;

export const taskRelationCreateBodySchema = z.object({
  toTaskId: z.uuid(),
  kind: taskRelationKindSchema,
});
export type TaskRelationCreateBody = z.infer<typeof taskRelationCreateBodySchema>;

/** Строковый булев query-параметр (`'true' | 'false'`). */
const boolQueryParam = z
  .enum(['true', 'false'])
  .transform((v) => v === 'true')
  .optional();

/** Парсер списка UUID из query-параметра (`id1,id2` или массив `string[]`). */
const uuidListQueryParam = z.preprocess((raw) => {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const parts = Array.isArray(raw) ? raw : String(raw).split(',');
  return parts.map((item) => String(item).trim()).filter(Boolean);
}, z.array(z.uuid()).min(1).max(100).optional());

export const listTasksQuerySchema = cursorQuerySchema.extend({
  /** mine — задачи, где я постановщик/ответственный/соисполнитель/наблюдатель;
   *  all — всё, что мне видно (подчинённые по оргструктуре, task.view_all). */
  scope: z.enum(['mine', 'all']).default('mine'),
  /** Режим экрана «Задачи» (#438, #1511, #2028): `my_actions` (требует моего действия),
   *  `my_unread` (требует внимания — незакрытые с непрочитанными сообщениями, 1:1 с `counters.unreadMessages`),
   *  `all_mine` (все мои), `all` (все доступные), `my_overdue` (мои просроченные, 1:1 с `counters.overdue`).
   *  При передаче важнее `scope`. */
  mode: taskListModeSchema.optional(),
  /** Уточнение «моих» по роли («делаю», «поручил», «помогаю», «наблюдаю»);
   *  `decider` — задачи, где я держатель шага (#433), серверный фильтр. */
  role: z.enum(['assignee', 'creator', 'coexecutor', 'observer', 'decider']).optional(),
  /** Только просроченные (deadline < now, состояние ∉ done/closed). */
  overdue: boolQueryParam,
  /** Подзадачи родителя. */
  parentId: z.uuid().optional(),
  /** Фильтр по наличию видимых подзадач (#1855). */
  hasSubtasks: boolQueryParam,
  typeId: z.uuid().optional(),
  view: z.enum(['list', 'kanban']).default('kanban'),
  search: z.string().trim().min(1).max(128).optional(),
  /** Фид колонки канбана: курсорная подгрузка порциями (industry-паттерн:
   *  колонки держат тысячи карточек, целиком не отдаются). */
  stageId: z.uuid().optional(),
  /** Фид объединённой колонки канбана из нескольких стадий с одинаковым именем (#438). */
  stageIds: uuidListQueryParam,
  /** Устаревшее: фид личной доски «Мой план» (снято в #438, колонка БД до #439). */
  personalStageId: z.uuid().optional(),
  /** Срез этапа «Итог» по дате завершения (дней назад, #438). */
  recentClosedDays: z.coerce.number().int().min(1).max(365).optional(),
  /** Вычислить главную кнопку-действие на карточках канбана батчем (#438). */
  includePrimaryAction: boolQueryParam,
  /** Задачи проекта (список/канбан в карточке проекта). */
  projectId: z.uuid().optional(),
  /** Задачи конкретной папки структуры проекта (рамка «Эта папка» вкладки #637). */
  nodeId: z.uuid().optional(),
  /** Задачи исполнителя (вкладка «Задачи» карточки сотрудника). */
  assigneeId: z.uuid().optional(),
  /** Расширение списка #435: фильтр/сортировка/группировка/итоги — JSON в
   *  query-параметрах (транспорт — jsonQueryParam). При наличии любого из
   *  них список идёт ext-конвейером: серверная сортировка по любой колонке,
   *  группы и итоги по всей видимой выборке. */
  filter: jsonQueryParam(listFilterSchema).optional(),
  filterTree: filterTreeQueryParam.optional(),
  viewId: z.uuid().optional(),
  sort: jsonQueryParam(z.array(listSortSchema).max(LIST_VIEW_LIMITS.sort)).optional(),
  group: jsonQueryParam(listGroupSchema).optional(),
  totals: jsonQueryParam(z.array(listTotalSchema).max(LIST_VIEW_LIMITS.totals)).optional(),
});

export type ListTasksQuery = z.infer<typeof listTasksQuerySchema>;
