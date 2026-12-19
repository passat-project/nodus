import { z } from 'zod';

import {
  customFieldChangeSchema,
  CUSTOM_FIELD_LIMITS,
} from '../custom-fields/custom-field-values.js';
import { lockEditorsSchema } from '../forms/field-lock.js';

/**
 * Каталог доменных событий модуля tasks (I9; каталог api-conventions.md,
 * только расширяется). Payload минимальный и клиентски видим (gateway
 * рассылает те же события). `audience` — пользователи, которым событие
 * доставляется в user-комнаты (постановщик, ответственный, соисполнители,
 * наблюдатели; при снятии участника — включая снятого, чтобы его клиент
 * убрал задачу); поле служебное — gateway вырезает его до отправки клиенту
 * (#328). Клиент применяет событие как сигнал к инвалидации кэша.
 */
export const TASK_EVENTS = {
  CREATED: 'task.created',
  UPDATED: 'task.updated',
  STAGE_CHANGED: 'task.stage_changed',
  /** Действие без смены статуса (#633): запись в журнал и блок в чате. */
  ACTION_PRESSED: 'task.action_pressed',
  STATUS_CHANGED: 'task.status_changed',
  PERSONAL_STAGE_CHANGED: 'task.personal_stage_changed',
  ASSIGNED: 'task.assigned',
  PARTICIPANTS_CHANGED: 'task.participants_changed',
  CHECKLIST_CHANGED: 'task.checklist_changed',
  COMPLETED: 'task.completed',
  OVERDUE: 'task.overdue',
  /** Однократное напоминание за 1 рабочий день до срока задачи (#1676). */
  DEADLINE_SOON: 'task.deadline_soon',
  TIME_LOGGED: 'task.time_logged',
  /** Редактирование существующей записи времени (#1374): хранит дифф «было → стало». */
  TIME_UPDATED: 'task.time_updated',
  TIMER_STARTED: 'task.timer_started',
  TIMER_STOPPED: 'task.timer_stopped',
  /** Пауза/продолжение таймера (#1049): личные события сотрудника
   *  (audience = [userId]), в общую историю задачи не идут. */
  TIMER_PAUSED: 'task.timer_paused',
  TIMER_RESUMED: 'task.timer_resumed',
  RESULT_SET: 'task.result_set',
  RELATION_CHANGED: 'task.relation_changed',
  DELETED: 'task.deleted',
  PERSONAL_STAGE_CREATED: 'task.personal_stage_created',
  PERSONAL_STAGE_UPDATED: 'task.personal_stage_updated',
  PERSONAL_STAGE_ARCHIVED: 'task.personal_stage_archived',
  /** Пересчитан счётчик комментариев (сообщений беседы задачи, #252):
   *  клиент ставит точное значение без рефеча досок. */
  COMMENTS_COUNTED: 'task.comments_counted',
  /** Задачное: смена типа у задачи (audience — участники, #378). */
  TYPE_CHANGED: 'task.type_changed',
  /** Старт сбора отметок (#434): участникам нужно сдать своё. Для
   *  «Все сотрудники» событие не эмитится — запрос виден в «Моих задачах». */
  PRESS_REQUESTED: 'task.press_requested',
  /** Участник сдал отметку (#434): компактный блок в чате малых раундов. */
  PRESS_SUBMITTED: 'task.press_submitted',
  /** Ответственный вернул результаты на доработку (#434): адресное
   *  уведомление участникам и блок в чате малых раундов. */
  PRESS_RETURNED: 'task.press_returned',
  /** Все сдали, но проверки кнопки не прошли (#434, В1): отметка последнего
   *  сохранена, ответственному нужно устранить причину и нажать самому. */
  PRESS_BLOCKED: 'task.press_blocked',
  /** Изменился набор держателей «требует моего действия» задачи (#438):
   *  адресное событие для мгновенного обновления счётчика на значке «Задачи». */
  HOLDERS_CHANGED: 'task.holders_changed',
  /** Вложение прикреплено к карточке задачи (#495). */
  ATTACHMENT_ADDED: 'task.attachment_added',
  /** Вложение удалено из карточки задачи или очищено из корзины (#495). */
  ATTACHMENT_REMOVED: 'task.attachment_removed',
  /** Файл задачи обновлён: новая версия ONLYOFFICE или восстановление из корзины (#495). */
  ATTACHMENT_UPDATED: 'task.attachment_updated',
} as const;

export type TaskEventType = (typeof TASK_EVENTS)[keyof typeof TASK_EVENTS];

/** Общая часть payload событий задачи. */
export const taskEventBaseSchema = z.object({
  taskId: z.uuid(),
  number: z.number().int().min(1),
  audience: z.array(z.uuid()),
});
export type TaskEventBase = z.infer<typeof taskEventBaseSchema>;

export const taskCreatedPayloadSchema = taskEventBaseSchema.extend({
  title: z.string(),
  creatorId: z.uuid(),
  assigneeId: z.uuid(),
  coexecutorIds: z.array(z.uuid()),
  observerIds: z.array(z.uuid()),
  projectId: z.uuid().nullable(),
  parentId: z.uuid().nullable(),
  /** Узел структуры (#467/#632): агрегаты «задачи папки» у формул. */
  nodeId: z.uuid().nullable().optional(),
  source: z.enum(['manual', 'chat_message', 'letter']),
  sourceId: z.uuid().nullable(),
  /** Решающие начального статуса (#1616): внешние согласующие, от которых
   *  сразу после создания задачи ждут решения (`action.decision`). */
  deciderIds: z.array(z.uuid()).optional(),
  /** Держатели ролевых кнопок начального статуса (#1616): уведомление `task.stage_action`. */
  roleActionUserIds: z.array(z.uuid()).optional(),
});
export type TaskCreatedPayload = z.infer<typeof taskCreatedPayloadSchema>;

/** Правка полей: список изменённых ключей (значения — дочитываются API).
 *  Кастомные поля (#431): в `fields` — ключи `cf.<id>`, реальные изменения
 *  значений — в `customFieldChanges` (long_text обрезан до 500, ≤ 50).
 *  `projectId`/`previousProjectId` (#52): перенос задачи между проектами —
 *  обе проекции участников пересчитываются (optional — старые события).
 *  `nodeId`/`previousNodeId` (#467): перенос задачи между узлами дерева
 *  проекта; смена проекта обнуляет узел (nodeId=null). */
export const taskUpdatedPayloadSchema = taskEventBaseSchema.extend({
  fields: z.array(z.string()),
  title: z.string().optional(),
  /** Прежнее название задачи при переименовании (для системных логов чата, #733). */
  previousTitle: z.string().optional(),
  deadline: z.iso.datetime().nullable().optional(),
  /** Прежний крайний срок при смене срока (для «было → стало» в чате, #733). */
  previousDeadline: z.iso.datetime().nullable().optional(),
  /** Приоритет задачи при смене приоритета (для системных логов чата, #733). */
  priority: z.string().optional(),
  previousPriority: z.string().optional(),
  projectId: z.uuid().nullable().optional(),
  previousProjectId: z.uuid().nullable().optional(),
  nodeId: z.uuid().nullable().optional(),
  previousNodeId: z.uuid().nullable().optional(),
  /** Родитель (#632): агрегат подзадач пересчитывается у старого и нового. */
  parentId: z.uuid().nullable().optional(),
  previousParentId: z.uuid().nullable().optional(),
  customFieldChanges: z.array(customFieldChangeSchema).max(CUSTOM_FIELD_LIMITS.changes).optional(),
  /** Формульная запись (#632): значение посчитано пересчётом ПОСЛЕ правки
   *  источника — клиент обязан перечитать деталь даже у автора мутации. */
  formulaWrite: z.boolean().optional(),
  /** Поставленные/тронутые замки (#496, Р4/Р9): ручная правка закреплённого
   *  (PATCH, окно кнопки) и нажатие кнопки с «Закрепить после нажатия».
   *  `fields` содержит `'locks'`, `customFieldChanges` при этом нет —
   *  пересчёт формул на таком payload ничего не делает. Окно создания
   *  кладёт замки в саму строку `task.created`. */
  locks: z
    .array(z.object({ key: z.string().min(1).max(64), editors: lockEditorsSchema }))
    .max(30)
    .optional(),
  /** Причина ручной правки закреплённого (#496, Р4): постановщик или право
   *  `task.edit_locked` — история и аудит; приходит вместе с `locks`. */
  lockReason: z.string().max(500).optional(),
  /** Срок ФАКТИЧЕСКИ изменён (#996): PATCH присылает `deadline` и при
   *  неизменном значении («просто сохранил»), поэтому адресатам уведомления
   *  нужен явный маркер, а не наличие `deadline` в payload. Роли — снимок
   *  состава на момент правки: notifications адресует по ним, без чтения
   *  таблиц задач (I3). */
  deadlineChanged: z.boolean().optional(),
  creatorId: z.uuid().optional(),
  assigneeId: z.uuid().optional(),
  /** Соисполнители (без наблюдателей — им уведомления не шлём). */
  coexecutorIds: z.array(z.uuid()).optional(),
});
export type TaskUpdatedPayload = z.infer<typeof taskUpdatedPayloadSchema>;

export const taskStageChangedPayloadSchema = taskEventBaseSchema.extend({
  /** Название задачи на момент смены стадии (#1626): уведомления показывают его вместо имени стадии. */
  title: z.string().min(1).max(300).optional(),
  fromStageId: z.uuid(),
  toStageId: z.uuid(),
  toStageName: z.string(),
  fromState: z.string(),
  toState: z.string(),
  /** Итог целевой стадии, если она в этапе «Итог» (#378/#430; optional —
   *  старые события журнала не несут поля). */
  toStageOutcome: z.enum(['success', 'cancelled', 'rejected']).nullable().optional(),
  /** Почему сменилась стадия: кнопка маршрута / перенос публикации /
   *  смена типа (#378, ADR-0021). */
  cause: z.enum(['transition', 'workflow_migration', 'type_change']).optional(),
  transitionId: z.uuid().nullable(),
  /** Гейт пройден обходом с причиной (task.override_gate). */
  overriddenGates: z.array(z.string()).optional(),
  /** Текст причины обхода гейта («Выполнить всё равно») — история и аудит
   *  (ADR-0020); есть только вместе с overriddenGates. */
  reason: z.string().max(500).optional(),
  creatorId: z.uuid(),
  assigneeId: z.uuid(),
  /** Родитель подзадачи (#1441): клиент обновляет гейт `no_open_subtasks` и замочек родителя в реальном времени. */
  parentId: z.uuid().nullable().optional(),
  /** Перевод выполнен автоматизацией (правило/шаг, #1452) — клиент не глушит WS-эхо инициатора. */
  automation: z.boolean().optional(),
  /** Ответственный ДО перехода, если окно его сменило (#741). Блоку перехода
   *  в чате нужен точный признак «нажавший был участником беседы в момент
   *  нажатия»: смена ответственного сама снимает его с состава `sync`-ом,
   *  а причина не должна из-за этого пропадать. */
  previousAssigneeId: z.uuid().optional(),
  /** Соисполнители — адресаты «задача отменена» (наблюдатели — без звука). */
  coexecutorIds: z.array(z.uuid()).optional(),
  /** Решающие нового статуса (#433) — адресаты «Ждёт вашего решения» и
   *  получатели realtime-инвалидации; уже отфильтрованы по видимости.
   *  Потолок — предохранитель от раздувания события. */
  deciderIds: z.array(z.uuid()).max(200).optional(),
  /** Журнал перехода (#380): id строки `transition_records`; блок в чате
   *  пишется только для событий с ним (старые события его не несут). */
  recordId: z.uuid().optional(),
  /** Названия для блока перехода в чате (лимиты — контракт блока). */
  transitionName: z.string().min(1).max(32).optional(),
  fromStageName: z.string().min(1).max(40).optional(),
  /** Текст раздела «Причина / комментарий» окна перехода и его подпись. */
  comment: z.string().max(2000).optional(),
  commentLabel: z.string().max(60).optional(),
  /** Итог, созданный переходом: файлы считаются по живым вложениям. */
  result: z
    .object({
      resultId: z.uuid(),
      fileCount: z.number().int().min(0),
      messageCount: z.number().int().min(0).max(50),
    })
    .optional(),
});
export type TaskStageChangedPayload = z.infer<typeof taskStageChangedPayloadSchema>;

/** Нажатие действия (#633): статус не меняется, запись журнала есть.
 *  Блок в чате задачи — всегда (иначе нажатие не видно в ленте); текст —
 *  комментарий/причина окна, если они есть. */
export const taskActionPressedPayloadSchema = taskEventBaseSchema.extend({
  actionId: z.uuid(),
  actionName: z.string().min(1).max(40),
  /** Статус, в котором нажали (остаётся прежним). */
  stageName: z.string().min(1).max(40),
  /** Строка `transition_records` — идемпотентность блока в чате. */
  recordId: z.uuid(),
  comment: z.string().max(2000).optional(),
  commentLabel: z.string().max(60).optional(),
  /** Итог, созданный окном действия: файлы/сообщения считаются по живым. */
  result: z
    .object({
      resultId: z.uuid(),
      fileCount: z.number().int().min(0),
      messageCount: z.number().int().min(0).max(50),
    })
    .optional(),
});
export type TaskActionPressedPayload = z.infer<typeof taskActionPressedPayloadSchema>;

export const taskAssignedPayloadSchema = taskEventBaseSchema.extend({
  title: z.string(),
  assigneeId: z.uuid(),
  previousAssigneeId: z.uuid().nullable(),
  /** Проект задачи (#52): проекция участников проекта слушает. */
  projectId: z.uuid().nullable(),
});
export type TaskAssignedPayload = z.infer<typeof taskAssignedPayloadSchema>;

export const taskParticipantsChangedPayloadSchema = taskEventBaseSchema.extend({
  title: z.string(),
  added: z.array(z.object({ userId: z.uuid(), role: z.enum(['coexecutor', 'observer']) })),
  removed: z.array(z.uuid()),
  /** Проект задачи (#52): проекция участников проекта слушает. */
  projectId: z.uuid().nullable(),
  /** Причина правки закреплённых участников (#496, Р4). */
  lockReason: z.string().max(500).optional(),
  /** Без уведомления добавленным (например, авто-наблюдение решающего после решения, #440). */
  silent: z.boolean().optional(),
});
export type TaskParticipantsChangedPayload = z.infer<typeof taskParticipantsChangedPayloadSchema>;

/** Удаление задачи: проекции (канал, участники проекта) распускают состав. */
export const taskDeletedPayloadSchema = taskEventBaseSchema.extend({
  projectId: z.uuid().nullable(),
  /** Название удалённой задачи — превью уведомления «Задача удалена» (#1545). */
  title: z.string().optional(),
  /** Место удалённой задачи (#632): формулы папки/подзадач пересчитываются. */
  nodeId: z.uuid().nullable().optional(),
  parentId: z.uuid().nullable().optional(),
  /** Ответственный удалённой задачи — уведомление об удалении (#1545). */
  assigneeId: z.uuid().nullable().optional(),
  /** Соисполнители удалённой задачи (#1545). */
  coexecutorIds: z.array(z.uuid()).optional(),
});
export type TaskDeletedPayload = z.infer<typeof taskDeletedPayloadSchema>;

export const taskOverduePayloadSchema = taskEventBaseSchema.extend({
  title: z.string(),
  deadline: z.iso.datetime(),
  creatorId: z.uuid(),
  assigneeId: z.uuid(),
});
export type TaskOverduePayload = z.infer<typeof taskOverduePayloadSchema>;

/** Напоминание о скором сроке (за 1 рабочий день по календарю компании, #1676). */
export const taskDeadlineSoonPayloadSchema = taskEventBaseSchema.extend({
  title: z.string(),
  deadline: z.iso.datetime(),
  creatorId: z.uuid(),
  assigneeId: z.uuid(),
  coexecutorIds: z.array(z.uuid()),
});
export type TaskDeadlineSoonPayload = z.infer<typeof taskDeadlineSoonPayloadSchema>;

export const taskTimeLoggedPayloadSchema = taskEventBaseSchema.extend({
  entryId: z.uuid(),
  userId: z.uuid(),
  minutes: z.number().int(),
  spentMinutes: z.number().int(),
  /** Расширенные метаданные для журнала истории времени (#1374; опциональны для старых событий). */
  date: z.iso.date().optional(),
  comment: z.string().nullable().optional(),
  method: z.enum(['manual', 'timer']).optional(),
  entryMinutes: z.number().int().min(0).optional(),
  entryUserId: z.uuid().optional(),
  deleted: z.boolean().optional(),
  /** Родитель подзадачи (#1452): обновляет агрегаты времени родителя без F5. */
  parentId: z.uuid().nullable().optional(),
});
export type TaskTimeLoggedPayload = z.infer<typeof taskTimeLoggedPayloadSchema>;

/** Редактирование существующей записи времени (#1374): дифф полей «было → стало». */
export const taskTimeUpdatedPayloadSchema = taskEventBaseSchema.extend({
  entryId: z.uuid(),
  userId: z.uuid(),
  entryUserId: z.uuid(),
  minutes: z.number().int(),
  spentMinutes: z.number().int(),
  changes: z.object({
    minutes: z.object({ from: z.number().int().min(0), to: z.number().int().min(0) }).optional(),
    date: z.object({ from: z.iso.date(), to: z.iso.date() }).optional(),
    comment: z.object({ from: z.string().nullable(), to: z.string().nullable() }).optional(),
  }),
  /** Родитель подзадачи (#1452): обновляет агрегаты времени родителя без F5. */
  parentId: z.uuid().nullable().optional(),
});
export type TaskTimeUpdatedPayload = z.infer<typeof taskTimeUpdatedPayloadSchema>;

/** События таймера (#1049): личные, audience = [userId] владельца таймера;
 *  минут нет — время клиент считает по записи/дочитывает API. */
export const taskTimerPausedPayloadSchema = taskEventBaseSchema.extend({
  entryId: z.uuid(),
  userId: z.uuid(),
});
export type TaskTimerPausedPayload = z.infer<typeof taskTimerPausedPayloadSchema>;

export const taskTimerResumedPayloadSchema = taskEventBaseSchema.extend({
  entryId: z.uuid(),
  userId: z.uuid(),
});
export type TaskTimerResumedPayload = z.infer<typeof taskTimerResumedPayloadSchema>;

/** Личный маршрут «Мой план»: событие только владельцу (audience = [owner]). */
export const taskPersonalStageEventPayloadSchema = z.object({
  stageId: z.uuid(),
  audience: z.array(z.uuid()),
});
export type TaskPersonalStageEventPayload = z.infer<typeof taskPersonalStageEventPayloadSchema>;

/** Счётчик комментариев задачи (#252): точное значение после пересчёта. */
export const taskCommentsCountedPayloadSchema = taskEventBaseSchema.extend({
  commentsCount: z.number().int().min(0),
});
export type TaskCommentsCountedPayload = z.infer<typeof taskCommentsCountedPayloadSchema>;

/** Смена типа задачи (#378): задачное событие с обычной аудиторией; стадия
 *  меняется только если прежней нет в новом маршруте. */
export const taskTypeChangedPayloadSchema = taskEventBaseSchema.extend({
  title: z.string(),
  typeId: z.uuid(),
  typeName: z.string(),
  fromTypeId: z.uuid(),
  workflowId: z.uuid(),
  stageId: z.uuid(),
  stageName: z.string(),
  /** Родитель и проект задачи (#1452) — для обновления родителя и дерева структуры. */
  parentId: z.uuid().nullable().optional(),
  projectId: z.uuid().nullable().optional(),
});
export type TaskTypeChangedPayload = z.infer<typeof taskTypeChangedPayloadSchema>;

/** Старт сбора (#434). `broadcast` — источник «Все сотрудники»: персональные
 *  уведомления не рассылаются (анти-спам), запрос виден в «Моих задачах». */
export const taskPressRequestedPayloadSchema = taskEventBaseSchema.extend({
  title: z.string(),
  transitionName: z.string().min(1).max(32),
  broadcast: z.boolean(),
  participantIds: z.array(z.uuid()).min(1).max(500),
});
export type TaskPressRequestedPayload = z.infer<typeof taskPressRequestedPayloadSchema>;

/** Сдача отметки (#434): компактный блок в чате малых раундов. Текст
 *  результата обрезан до 500 — блок не заменяет окно и аналитику. */
export const taskPressSubmittedPayloadSchema = taskEventBaseSchema.extend({
  title: z.string(),
  transitionName: z.string().min(1).max(32),
  broadcast: z.boolean(),
  result: z.object({
    text: z.string().max(500),
    fileCount: z.number().int().min(0),
    minutes: z.number().int().min(0).nullable(),
  }),
  pressed: z.number().int().min(0),
  total: z.number().int().min(0),
});
export type TaskPressSubmittedPayload = z.infer<typeof taskPressSubmittedPayloadSchema>;

/** Выборочный возврат (#434): адресаты — возвращённые участники; причина
 *  обязательна. `broadcast` — малый раунд vs «Все сотрудники». */
export const taskPressReturnedPayloadSchema = taskEventBaseSchema.extend({
  title: z.string(),
  transitionName: z.string().min(1).max(32),
  broadcast: z.boolean(),
  userIds: z.array(z.uuid()).min(1).max(500),
  reason: z.string().trim().min(1).max(500),
});
export type TaskPressReturnedPayload = z.infer<typeof taskPressReturnedPayloadSchema>;

/** Кворум собран, но кнопка не прошла проверки (#434, В1): ответственный
 *  получает причины и нажимает сам; повторного сбора нет. */
export const taskPressBlockedPayloadSchema = taskEventBaseSchema.extend({
  title: z.string(),
  transitionName: z.string().min(1).max(32),
  reasons: z.array(z.string().max(200)).max(20),
});
export type TaskPressBlockedPayload = z.infer<typeof taskPressBlockedPayloadSchema>;

/** Пересчитаны держатели «Моих действий» задачи (#438): audience = added ∪ removed. */
export const taskHoldersChangedPayloadSchema = z.object({
  taskId: z.uuid(),
  audience: z.array(z.uuid()),
});
export type TaskHoldersChangedPayload = z.infer<typeof taskHoldersChangedPayloadSchema>;

/** Вложение добавлено в карточку задачи (#495): чат клеит пачку по `batchId` (кроме `silent: true`). */
export const taskAttachmentAddedPayloadSchema = taskEventBaseSchema.extend({
  attachmentId: z.uuid(),
  fileId: z.uuid(),
  name: z.string().min(1).max(200),
  mime: z.string().min(1).max(128),
  size: z.number().int().min(0),
  batchId: z.uuid().optional(),
  /** true при создании задачи (до 5 мин автором) — системную строку в чат не пишем. */
  silent: z.boolean().optional(),
});
export type TaskAttachmentAddedPayload = z.infer<typeof taskAttachmentAddedPayloadSchema>;

/** Вложение удалено из карточки задачи или очищено из корзины (#495). */
export const taskAttachmentRemovedPayloadSchema = taskEventBaseSchema.extend({
  attachmentId: z.uuid(),
  fileId: z.uuid(),
  /** Имя файла для тихой строки чата; может отсутствовать при `silent: true` (корзина/fallback). */
  name: z.string().min(1).max(200).optional(),
  /** true — событие без системной строки в чате (удаление из «Хранилища» или fallback без файла). */
  silent: z.boolean().optional(),
});
export type TaskAttachmentRemovedPayload = z.infer<typeof taskAttachmentRemovedPayloadSchema>;

/** Файл задачи обновлён: новая версия ONLYOFFICE или восстановление из корзины (#495). */
export const taskAttachmentUpdatedPayloadSchema = taskEventBaseSchema.extend({
  fileId: z.uuid(),
  version: z.number().int().min(1),
  size: z.number().int().min(0),
});
export type TaskAttachmentUpdatedPayload = z.infer<typeof taskAttachmentUpdatedPayloadSchema>;
