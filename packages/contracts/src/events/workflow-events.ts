import { z } from 'zod';

import { processCategorySchema } from '../workflows/process-type.schemas.js';
import { automationViaSchema } from '../workflows/workflow-steps.schemas.js';

/**
 * Каталог доменных событий модуля «Процессы» (ADR-0024, I9; каталог
 * api-conventions.md, только расширяется). Каталожные события — без
 * `audience`: gateway рассылает их всем авторизованным сокетам (комната
 * presence), клиенты инвалидируют типы, статусы и маршруты. Payload
 * минимальный: подробности — GET /workflows/types, /workflows/:id.
 * Прежние имена `task.type_*` / `task.workflow_*` зарезервированы и не
 * эмитятся (#428); история задач читает старые записи event log.
 */
export const WORKFLOW_EVENTS = {
  TYPE_CREATED: 'workflow.type_created',
  TYPE_UPDATED: 'workflow.type_updated',
  TYPE_ARCHIVED: 'workflow.type_archived',
  PUBLISHED: 'workflow.published',
  LAYOUT_CHANGED: 'workflow.layout_changed',
  /** Шаг «Уведомить» (#634): кого и что уведомить — пишет модуль уведомлений. */
  STEP_NOTICE: 'workflow.step_notice',
  /** Шаг «Написать в чат» (#634): сообщение в чат записи или канал проекта —
   *  пишет модуль чатов. */
  STEP_MESSAGE: 'workflow.step_message',
  /** Правило отключилось само после серии сбоев (#448): уведомление владельцу
   *  пишет модуль уведомлений (`kind = rule_disabled`). */
  RULE_DISABLED: 'workflow.rule_disabled',
} as const;

export type WorkflowEventType = (typeof WORKFLOW_EVENTS)[keyof typeof WORKFLOW_EVENTS];

/** Каталожные события «Процессов» — явный список для gateway (у ADR-0025
 *  будут некаталожные `workflow.*` с собственной адресацией). */
export const WORKFLOW_CATALOG_EVENTS: readonly string[] = [
  WORKFLOW_EVENTS.TYPE_CREATED,
  WORKFLOW_EVENTS.TYPE_UPDATED,
  WORKFLOW_EVENTS.TYPE_ARCHIVED,
  WORKFLOW_EVENTS.PUBLISHED,
  WORKFLOW_EVENTS.LAYOUT_CHANGED,
];

export const workflowTypeCreatedPayloadSchema = z.object({
  typeId: z.uuid(),
  name: z.string(),
  category: processCategorySchema,
});
export type WorkflowTypeCreatedPayload = z.infer<typeof workflowTypeCreatedPayloadSchema>;

export const workflowTypeUpdatedPayloadSchema = z.object({
  typeId: z.uuid(),
  /** Изменённые ключи свойств типа. */
  fields: z.array(z.string()),
});
export type WorkflowTypeUpdatedPayload = z.infer<typeof workflowTypeUpdatedPayloadSchema>;

export const workflowTypeArchivedPayloadSchema = z.object({
  typeId: z.uuid(),
});
export type WorkflowTypeArchivedPayload = z.infer<typeof workflowTypeArchivedPayloadSchema>;

export const workflowPublishedPayloadSchema = z.object({
  workflowId: z.uuid(),
  /** Типы, идущие по маршруту. */
  typeIds: z.array(z.uuid()),
  version: z.number().int().min(1),
  /** Категория сущностей маршрута: по ней outbox-обработчик выбирает
   *  адаптер модуля-владельца (ADR-0024). */
  category: processCategorySchema,
  /** Переносы сущностей из архивированных статусов (≤ 20) — вход фонового
   *  задания: его ставит outbox-обработчик события (доставка at-least-once). */
  moves: z.array(z.object({ fromStageId: z.uuid(), toStageId: z.uuid() })),
  /** Статусы со сменой группы (сущности пересчитываются фоном). */
  restates: z.array(z.object({ stageId: z.uuid(), systemState: z.string() })),
});
export type WorkflowPublishedPayload = z.infer<typeof workflowPublishedPayloadSchema>;

export const workflowLayoutChangedPayloadSchema = z.object({
  workflowId: z.uuid(),
});
export type WorkflowLayoutChangedPayload = z.infer<typeof workflowLayoutChangedPayloadSchema>;

/** Шаг «Уведомить» (#634): получатели уже развёрнуты движком шагов (активные
 *  сотрудники); запись — источник уведомления (ссылка в колокольчике). */
export const workflowStepNoticePayloadSchema = z.object({
  recordKind: z.enum(['task', 'letter', 'project']),
  recordId: z.uuid(),
  recipientIds: z.array(z.uuid()).min(1),
  text: z.string().min(1),
  via: automationViaSchema,
});
export type WorkflowStepNoticePayload = z.infer<typeof workflowStepNoticePayloadSchema>;

/** Шаг «Написать в чат» (#634): автор — нажавший (или владелец правила). */
export const workflowStepMessagePayloadSchema = z.object({
  to: z.enum(['record_chat', 'project_channel']),
  recordKind: z.enum(['task', 'letter', 'project']),
  recordId: z.uuid(),
  authorId: z.uuid(),
  text: z.string().min(1),
  via: automationViaSchema,
  /** «Запись события» правила (#463, `attach: 'event_result'`): задача,
   *  созданная из записи, получила итог — чат пишет блок с её итогом. */
  eventRecord: z.object({ kind: z.literal('task'), id: z.uuid() }).optional(),
});
export type WorkflowStepMessagePayload = z.infer<typeof workflowStepMessagePayloadSchema>;

/** Автоотключение правила после серии сбоев (#448): владелец получает
 *  уведомление, журнал правила — причину «правило выключено». `ownerId` null —
 *  владельца нет, уведомлять некого. */
export const workflowRuleDisabledPayloadSchema = z.object({
  workflowId: z.uuid(),
  ruleId: z.string().min(1).max(64),
  ruleName: z.string().max(80),
  ownerId: z.uuid().nullable(),
});
export type WorkflowRuleDisabledPayload = z.infer<typeof workflowRuleDisabledPayloadSchema>;
