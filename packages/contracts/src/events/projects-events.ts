import { z } from 'zod';

import {
  CUSTOM_FIELD_LIMITS,
  customFieldChangeSchema,
} from '../custom-fields/custom-field-values.js';
import {
  projectParticipantSourceSchema,
  projectStatusSchema,
  projectVisibilitySchema,
} from '../projects/project.schemas.js';
import { taskSystemStateSchema } from '../workflows/workflow-primitives.schemas.js';
import { automationViaSchema } from '../workflows/workflow-steps.schemas.js';

/**
 * Каталог доменных событий модуля projects (#52, I9; каталог
 * api-conventions.md, только расширяется). Payload минимальный и клиентски
 * видим; значения для межмодульных обработчиков (crm не читает чужие
 * таблицы, I3) несёт payload: заказчик — с предыдущим значением.
 */
export const PROJECT_EVENTS = {
  CREATED: 'project.created',
  UPDATED: 'project.updated',
  /** Смена статуса проекта по кнопке маршрута (#856). */
  STAGE_CHANGED: 'project.stage_changed',
  /** Выполнено действие маршрута проекта без смены статуса (#856). */
  ACTION_PRESSED: 'project.action_pressed',
  /** Состав изменился действием человека (руководство/вступление/уход) или
   *  следствием смены видимости — попадает в ленту «История» (#699). */
  PARTICIPANTS_CHANGED: 'project.participants_changed',
  /** Автоматический пересчёт состава: проекция из задач и синк руководства
   *  (#699). Потребителям ростера (канал, кэш видимости, веб-инвалидация)
   *  обрабатывается наравне с participants_changed, но в историю не пишется:
   *  суть уже читается строкой изменённого поля. */
  ROSTER_SYNCED: 'project.roster_synced',
  /** Дерево проекта (#467): события узлов — они же аудит-след структуры
   *  (gateway маршрутизирует только node_updated — адресно участникам,
   *  #632: правка атрибутов папки обновляет дерево и формулы наследников;
   *  реалтайма остальных событий узлов до пилота нет). */
  NODE_CREATED: 'project.node_created',
  NODE_UPDATED: 'project.node_updated',
  NODE_MOVED: 'project.node_moved',
  NODE_DELETED: 'project.node_deleted',
  /** Показатели папки пересчитались и изменились (#865): адресная рассылка
   *  участникам проекта для обновления дерева, панели и списка папок без F5. */
  NODE_INDICATORS_UPDATED: 'project.node_indicators_updated',
  /** Выполнено действие папки без смены статуса (#865): попадает в историю
   *  проекта и доставляется участникам проекта по WS. */
  NODE_ACTION_EXECUTED: 'project.node_action_executed',
  /** Каталог видов папок (#556): форма и возможности вида изменились.
   *  Каталожное событие — gateway рассылает всем в presence (О6). */
  NODE_KIND_CHANGED: 'project.node_kind_changed',
  /** Каталог типов проектов (#631, Р10): форма типа (слоты атрибутов),
   *  название, значок, цвет, архив. Каталожное — рассылается всем. */
  TYPE_CHANGED: 'project.type_changed',
  /** Тип проекта создан копией другого типа (#857): форма и допустимые виды
   *  папок унаследованы; «Процессы» повторяют для копии исключения основы
   *  («где создаётся», #665). Каталожное — рассылается всем. */
  TYPE_COPIED: 'project.type_copied',
  /** Схема идущего проекта изменена с причиной (#38 п.15): пишется в историю проекта. */
  SCHEME_UPDATED: 'project.scheme_updated',
  /** Стартовая форма создала костяк папок проекта (#468): пишется в историю проекта. */
  COMPOSITION_CREATED: 'project.composition_created',
  /** Сработала связь/веха схемы проекта или исполнитель роли не найден (#38): в историю. */
  SCHEME_TRIGGERED: 'project.scheme_triggered',
  /** Пересчёт держателей ручной кнопки маршрута проекта (#1416): живые счётчики. */
  HOLDERS_CHANGED: 'project.holders_changed',
} as const;

export type ProjectEventType = (typeof PROJECT_EVENTS)[keyof typeof PROJECT_EVENTS];

/** Каталожные события проектов (ADR-0030 «Дополнение (#556)»): справочные
 *  данные без персональных данных и без привязки к проекту — рассылаются
 *  всем, как каталог атрибутов (`custom_field.*`). */
export const PROJECT_CATALOG_EVENTS = [
  PROJECT_EVENTS.NODE_KIND_CHANGED,
  PROJECT_EVENTS.TYPE_CHANGED,
  PROJECT_EVENTS.TYPE_COPIED,
] as const;

export type ProjectCatalogEventType = (typeof PROJECT_CATALOG_EVENTS)[number];

/** События проекта с адресной аудиторией (#646): gateway рассылает их в
 *  user-комнаты участников, а не в общий presence — имя/шифр секретного
 *  проекта не должны утекать всем. `audience` — служебное поле, клиенту
 *  не уходит (снимает gateway). `node_updated` — с #632: правка атрибутов
 *  папки и пересчёт её формул меняют дерево и формулы типов записей-
 *  наследников; без адресной рассылки эти значения живут до F5. */
export const PROJECT_AUDIENCE_EVENTS = [
  PROJECT_EVENTS.CREATED,
  PROJECT_EVENTS.UPDATED,
  PROJECT_EVENTS.STAGE_CHANGED,
  PROJECT_EVENTS.ACTION_PRESSED,
  PROJECT_EVENTS.PARTICIPANTS_CHANGED,
  PROJECT_EVENTS.ROSTER_SYNCED,
  PROJECT_EVENTS.NODE_CREATED,
  PROJECT_EVENTS.NODE_UPDATED,
  PROJECT_EVENTS.NODE_MOVED,
  PROJECT_EVENTS.NODE_DELETED,
  PROJECT_EVENTS.NODE_INDICATORS_UPDATED,
  PROJECT_EVENTS.NODE_ACTION_EXECUTED,
  PROJECT_EVENTS.SCHEME_UPDATED,
  PROJECT_EVENTS.COMPOSITION_CREATED,
  PROJECT_EVENTS.SCHEME_TRIGGERED,
  PROJECT_EVENTS.HOLDERS_CHANGED,
] as const;

export type ProjectAudienceEventType = (typeof PROJECT_AUDIENCE_EVENTS)[number];

export const projectCreatedPayloadSchema = z.object({
  projectId: z.uuid(),
  name: z.string(),
  /** null — «тема» без шифра. */
  code: z.string().nullable(),
  managerId: z.uuid(),
  assistantIds: z.array(z.uuid()),
  /** Заказчик — контрагент (#460); проекция crm слушает. */
  clientId: z.uuid().nullable(),
  visibility: projectVisibilitySchema,
  typeId: z.uuid(),
  /** Наблюдатели, заданные при создании (просмотр без прав правки). */
  observerIds: z.array(z.uuid()).optional(),
  /** Кому доставить событие (участники проекта); gateway снимает. */
  audience: z.array(z.uuid()).optional(),
});
export type ProjectCreatedPayload = z.infer<typeof projectCreatedPayloadSchema>;

/** Правка полей: список изменённых ключей + значения для обработчиков.
 *  `name` — канал проекта переименовывается («Проект: <имя>»); `status` —
 *  новое значение при статусном действии (лента «История»). */
export const projectUpdatedPayloadSchema = z.object({
  projectId: z.uuid(),
  fields: z.array(z.string()),
  name: z.string().optional(),
  /** Производный шифр (системный атрибут) — для колонок журнала/палитры. */
  code: z.string().nullable().optional(),
  status: projectStatusSchema.optional(),
  clientId: z.uuid().nullable().optional(),
  /** Прежний заказчик — crm убирает строку использования при смене/снятии. */
  previousClientId: z.uuid().nullable().optional(),
  /** Правку сделал движок формул, а не человек (#699): история помечает
   *  строку «Автоматически», актёр — лишь триггер пересчёта. */
  automatic: z.boolean().optional(),
  /** Запись выполнена движком формул (для фильтрации каскада и правил). */
  formulaWrite: z.boolean().optional(),
  /** Текущая глубина каскада пересчёта формул (защита от циклов). */
  formulaDepth: z.number().int().min(0).max(50).optional(),
  /** Изменение системного архива (`true` — в архив, `false` — из архива, #856). */
  archived: z.boolean().optional(),
  /** Изменения атрибутов проекта для триггера правил `field_changed` (#856). */
  customFieldChanges: z.array(customFieldChangeSchema).max(CUSTOM_FIELD_LIMITS.changes).optional(),
  /** Метка автоматического выполнения шагом кнопки или правилом (#856). */
  via: automationViaSchema.optional(),
  /** Кому доставить событие (участники проекта); gateway снимает. */
  audience: z.array(z.uuid()).optional(),
});
export type ProjectUpdatedPayload = z.infer<typeof projectUpdatedPayloadSchema>;

/** Смена статуса проекта по маршруту (#856): лента истории, правила и WS. */
export const projectStageChangedPayloadSchema = z.object({
  projectId: z.uuid(),
  fromStageId: z.uuid(),
  fromStageName: z.string().optional(),
  toStageId: z.uuid(),
  toStageName: z.string(),
  fromSystemState: taskSystemStateSchema,
  toSystemState: taskSystemStateSchema,
  transitionId: z.uuid().nullable(),
  transitionName: z.string().nullable(),
  comment: z.string().nullable().optional(),
  overrideReason: z.string().max(1000).nullable().optional(),
  overriddenGates: z.array(z.string()).max(10).optional(),
  adminBypass: z.boolean().optional(),
  /** Смена стадии выполнена автоматикой (авто-веха схемы / правило, #1416). */
  automation: z.boolean().optional(),
  /** Название проекта и руководство для модуля уведомлений без кросс-модульного чтения (I3, #1416). */
  projectName: z.string().optional(),
  managerId: z.uuid().optional(),
  assistantIds: z.array(z.uuid()).optional(),
  /** Сотрудники, от которых на новой стадии ждут ручной кнопки маршрута (#1416). */
  awaitingUserIds: z.array(z.uuid()).optional(),
  via: automationViaSchema.optional(),
  audience: z.array(z.uuid()).optional(),
});
export type ProjectStageChangedPayload = z.infer<typeof projectStageChangedPayloadSchema>;

/** Действие маршрута проекта без смены статуса (#856): лента истории и WS. */
export const projectActionPressedPayloadSchema = z.object({
  projectId: z.uuid(),
  actionId: z.uuid(),
  actionName: z.string(),
  comment: z.string().nullable().optional(),
  overrideReason: z.string().max(1000).nullable().optional(),
  overriddenGates: z.array(z.string()).max(10).optional(),
  adminBypass: z.boolean().optional(),
  via: automationViaSchema.optional(),
  audience: z.array(z.uuid()).optional(),
});
export type ProjectActionPressedPayload = z.infer<typeof projectActionPressedPayloadSchema>;

/** Действие над участием сотрудника (#699): добавлен, снят, смена роли. */
export const projectParticipantChangeSchema = z.object({
  userId: z.uuid(),
  action: z.enum(['added', 'removed', 'role_changed']),
  /** Источник участия до действия; null — строки не было. */
  from: projectParticipantSourceSchema.nullable(),
  /** Источник участия после действия; null — строки не стало. */
  to: projectParticipantSourceSchema.nullable(),
});
export type ProjectParticipantChange = z.infer<typeof projectParticipantChangeSchema>;

/** Причина изменения состава, видимая в истории (#699). */
export const projectParticipantsReasonSchema = z.enum(['manual', 'join', 'leave', 'visibility']);
export type ProjectParticipantsReason = z.infer<typeof projectParticipantsReasonSchema>;

/** Состав участников проекта изменился действием (#699): канал проекта
 *  пересобирает roster (Р8), вкладка «Участники» и «История» перечитываются.
 *  `changes` — семантика действий: кто добавлен/снят/сменил роль. Записи
 *  старого формата (до #699) несут только `changedUserIds`. */
export const projectParticipantsChangedPayloadSchema = z.object({
  projectId: z.uuid(),
  changedUserIds: z.array(z.uuid()),
  /** Причина; отсутствует у автоматических записей старого формата. */
  reason: projectParticipantsReasonSchema.optional(),
  /** Действия состава; пусто — запись старого формата. */
  changes: z.array(projectParticipantChangeSchema).optional(),
  /** Новое значение видимости, вызвавшей очистку состава
   *  (`reason='visibility'`). */
  visibility: projectVisibilitySchema.optional(),
  /** Кому доставить событие (участники проекта); gateway снимает. */
  audience: z.array(z.uuid()).optional(),
});
export type ProjectParticipantsChangedPayload = z.infer<
  typeof projectParticipantsChangedPayloadSchema
>;

/** Автоматический пересчёт состава (#699): проекция из задач и синк
 *  руководства. Не пишется в ленту «История» — для потребителей ростера
 *  (канал, кэш видимости) это то же изменение состава, что и
 *  `participants_changed`. */
export const projectRosterSyncedPayloadSchema = z.object({
  projectId: z.uuid(),
  changedUserIds: z.array(z.uuid()),
  /** Кому доставить событие (участники проекта); gateway снимает. */
  audience: z.array(z.uuid()).optional(),
});
export type ProjectRosterSyncedPayload = z.infer<typeof projectRosterSyncedPayloadSchema>;

// ===== Дерево проекта (#467) =====

/** Узел создан (в т.ч. пакетно — по событию на каждый). */
export const projectNodeCreatedPayloadSchema = z.object({
  projectId: z.uuid(),
  nodeId: z.uuid(),
  parentId: z.uuid().nullable(),
  kindId: z.uuid(),
  name: z.string(),
  audience: z.array(z.uuid()).optional(),
});
export type ProjectNodeCreatedPayload = z.infer<typeof projectNodeCreatedPayloadSchema>;

/** Правка узла: имя/код/вид/значения; fields — изменённые ключи, включая
 *  `cf.<id>` изменённых атрибутов (канон ADR-0029: значения — в событии
 *  изменения сущности, `long_text` обрезан до 500). */
export const projectNodeUpdatedPayloadSchema = z.object({
  projectId: z.uuid(),
  nodeId: z.uuid(),
  fields: z.array(z.string()),
  name: z.string().optional(),
  code: z.string().nullable().optional(),
  kindId: z.uuid().optional(),
  /** Изменения значений атрибутов (≤ 50): потребитель #38 — правила схемы. */
  customFieldChanges: z.array(customFieldChangeSchema).max(CUSTOM_FIELD_LIMITS.changes).optional(),
  /** Запись выполнена фоновым пересчётом формулы (игнорируется правилами с `onAutomation: false`). */
  formulaWrite: z.boolean().optional(),
  /** Текущая глубина каскада пересчёта формул (защита от циклов). */
  formulaDepth: z.number().int().min(0).max(50).optional(),
});
export type ProjectNodeUpdatedPayload = z.infer<typeof projectNodeUpdatedPayloadSchema>;

/** Перенос узла (DnD): прежний и новый родитель (null — корень). */
export const projectNodeMovedPayloadSchema = z.object({
  projectId: z.uuid(),
  nodeId: z.uuid(),
  parentId: z.uuid().nullable(),
  previousParentId: z.uuid().nullable(),
  audience: z.array(z.uuid()).optional(),
});
export type ProjectNodeMovedPayload = z.infer<typeof projectNodeMovedPayloadSchema>;

/** Узел удалён насовсем (узлы без архивации; пустой — вердикт 30.10). */
export const projectNodeDeletedPayloadSchema = z.object({
  projectId: z.uuid(),
  nodeId: z.uuid(),
  parentId: z.uuid().nullable(),
  audience: z.array(z.uuid()).optional(),
});
export type ProjectNodeDeletedPayload = z.infer<typeof projectNodeDeletedPayloadSchema>;

/** Показатели папки пересчитались и изменились (#865). */
export const projectNodeIndicatorsUpdatedPayloadSchema = z.object({
  projectId: z.uuid(),
  nodeId: z.uuid(),
  indicatorIds: z.array(z.uuid()),
  /** Кому доставить событие (участники проекта); gateway снимает. */
  audience: z.array(z.uuid()).optional(),
});
export type ProjectNodeIndicatorsUpdatedPayload = z.infer<
  typeof projectNodeIndicatorsUpdatedPayloadSchema
>;

/** Действие папки выполнено (#865): запись в истории проекта и WS-инвалидация. */
export const projectNodeActionExecutedPayloadSchema = z.object({
  projectId: z.uuid(),
  nodeId: z.uuid(),
  nodeName: z.string(),
  actionId: z.uuid(),
  actionName: z.string(),
  comment: z.string().nullable().optional(),
  overrideReason: z.string().max(1000).nullable().optional(),
  overriddenGates: z.array(z.string()).max(10).optional(),
  createdTaskIds: z.array(z.uuid()).default([]),
  adminBypass: z.boolean().optional(),
  /** Кому доставить событие (участники проекта); gateway снимает. */
  audience: z.array(z.uuid()).optional(),
});
export type ProjectNodeActionExecutedPayload = z.infer<
  typeof projectNodeActionExecutedPayloadSchema
>;

/** Вид папки изменился (#556, Р10, #469): форма, показатели, действия или метаданные.
 *  `fields` — изменённые ключи (`form`, `indicators`, `actions`, `titleFormula`, `name`,
 *  `icon`, `color`, `archivedAt`); `form` — для переписи обработчиком удаления атрибута. */
export const projectNodeKindChangedPayloadSchema = z.object({
  kindId: z.uuid(),
  change: z.enum(['created', 'updated', 'archived', 'restored']),
  fields: z.array(z.string()),
});
export type ProjectNodeKindChangedPayload = z.infer<typeof projectNodeKindChangedPayloadSchema>;

/** Тип проекта изменился (#631, Р10): форма-слоты, справочные поля, архив.
 *  `form` в `fields` — слоты и привязки атрибутов перечитаны.
 *  `sourceTypeId` при `change=created` — тип создан КОПИЕЙ основы: модель
 *  связей (#857) не расчищает ему список подключённых типов — наследование
 *  делает подписчик `project.type_copied`. */
export const projectTypeChangedPayloadSchema = z.object({
  typeId: z.uuid(),
  change: z.enum(['created', 'updated', 'archived', 'restored']),
  fields: z.array(z.string()),
  sourceTypeId: z.uuid().optional(),
});
export type ProjectTypeChangedPayload = z.infer<typeof projectTypeChangedPayloadSchema>;

/** Тип проекта создан копией (#857): подписчик «Процессов» повторяет для
 *  нового типа исключения основы (`config.creation`, #665). */
export const projectTypeCopiedPayloadSchema = z.object({
  typeId: z.uuid(),
  sourceTypeId: z.uuid(),
});
export type ProjectTypeCopiedPayload = z.infer<typeof projectTypeCopiedPayloadSchema>;

/** Схема идущего проекта изменена (#38 п.15): фиксирует причину и сводку изменений. */
export const projectSchemeUpdatedPayloadSchema = z.object({
  projectId: z.uuid(),
  reason: z.string(),
  summary: z.string(),
  audience: z.array(z.uuid()).optional(),
});
export type ProjectSchemeUpdatedPayload = z.infer<typeof projectSchemeUpdatedPayloadSchema>;

/** Состав проекта создан по дереву (#468): фиксирует число созданных папок. */
export const projectCompositionCreatedPayloadSchema = z.object({
  projectId: z.uuid(),
  foldersCreated: z.number().int().min(0),
  tasksCreated: z.number().int().min(0).optional(),
  audience: z.array(z.uuid()).optional(),
});
export type ProjectCompositionCreatedPayload = z.infer<
  typeof projectCompositionCreatedPayloadSchema
>;

/** Срабатывание схемы проекта (#38): создание работы, веха или фолбэк роли. */
export const projectSchemeTriggeredPayloadSchema = z.object({
  projectId: z.uuid(),
  summary: z.string(),
  cardId: z.string().optional(),
  edgeId: z.string().optional(),
  taskId: z.uuid().optional(),
  audience: z.array(z.uuid()).optional(),
});
export type ProjectSchemeTriggeredPayload = z.infer<typeof projectSchemeTriggeredPayloadSchema>;

/** Пересчёт держателей ручной кнопки маршрута проекта (#1416): обновляет счётчики рейки. */
export const projectHoldersChangedPayloadSchema = z.object({
  projectId: z.uuid(),
  /** Изменённый круг держателей (прежние ∪ новые); gateway снимает поле. */
  audience: z.array(z.uuid()).optional(),
});
export type ProjectHoldersChangedPayload = z.infer<typeof projectHoldersChangedPayloadSchema>;
