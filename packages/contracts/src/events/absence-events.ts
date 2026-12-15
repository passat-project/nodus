import { z } from 'zod';

import { absenceTypeSchema } from '../absences/absence-types.js';

/**
 * Каталог событий модуля «Отсутствия» (#1097, #1485; I9, api-conventions.md):
 * - `CREATED` / `UPDATED` / `DELETED` / `SETTINGS_UPDATED` — broadcast в `presence`
 *   с минимальным payload без приватных причин и комментариев;
 * - `COUNTERS_CHANGED` — адресное WS-событие в `user:{id}` комнаты (`audience` вырезает gateway);
 * - `REQUESTED` / `REQUESTED_URGENT` / `APPROVED` / `REJECTED` / `REMINDER` — внутренние
 *   события outbox только для модуля `notifications`, по WS клиентам не рассылаются.
 */
export const ABSENCE_EVENTS = {
  CREATED: 'absence.created',
  UPDATED: 'absence.updated',
  DELETED: 'absence.deleted',
  SETTINGS_UPDATED: 'absence.settings_updated',
  COUNTERS_CHANGED: 'absence.counters_changed',
  REQUESTED: 'absence.requested',
  REQUESTED_URGENT: 'absence.requested_urgent',
  APPROVED: 'absence.approved',
  REJECTED: 'absence.rejected',
  REMINDER: 'absence.reminder',
} as const;

export type AbsenceEventType = (typeof ABSENCE_EVENTS)[keyof typeof ABSENCE_EVENTS];

/** События без `audience`: gateway рассылает их в presence-комнату (всем). */
export const ABSENCE_BROADCAST_EVENTS: readonly string[] = [
  ABSENCE_EVENTS.CREATED,
  ABSENCE_EVENTS.UPDATED,
  ABSENCE_EVENTS.DELETED,
  ABSENCE_EVENTS.SETTINGS_UPDATED,
];

/** Адресные WS-события отсутствий: gateway вырезает `audience` и шлёт в `user:{id}` комнаты. */
export const ABSENCE_AUDIENCE_EVENTS: readonly string[] = [ABSENCE_EVENTS.COUNTERS_CHANGED];

export const absenceChangedPayloadSchema = z.object({
  absenceId: z.uuid(),
  /** Чьё отсутствие изменилось. */
  userId: z.uuid(),
});
export type AbsenceChangedPayload = z.infer<typeof absenceChangedPayloadSchema>;

/** Событие обновления настроек напоминаний (`absences.settings`). */
export const absenceSettingsUpdatedPayloadSchema = z.object({
  updatedAt: z.iso.datetime(),
});
export type AbsenceSettingsUpdatedPayload = z.infer<typeof absenceSettingsUpdatedPayloadSchema>;

/** Адресное событие обновления счётчиков (`reason: 'seen'` не дёргает `requestsRoot`). */
export const absenceCountersChangedPayloadSchema = z.object({
  audience: z.array(z.uuid()).min(1),
  reason: z.enum(['seen', 'reminder']).optional(),
});
export type AbsenceCountersChangedPayload = z.infer<typeof absenceCountersChangedPayloadSchema>;

/** Внутреннее событие новой/сдвинутой заявки для `notifications` (не уходит в WS). */
export const absenceRequestedPayloadSchema = z.object({
  absenceId: z.uuid(),
  userId: z.uuid(),
  type: absenceTypeSchema,
  startDate: z.iso.date(),
  endDate: z.iso.date().nullable(),
  recipientIds: z.array(z.uuid()),
});
export type AbsenceRequestedPayload = z.infer<typeof absenceRequestedPayloadSchema>;

/** Внутреннее событие решения кадровика (одобрение/отклонение) для `notifications`. */
export const absenceDecisionPayloadSchema = z.object({
  absenceId: z.uuid(),
  userId: z.uuid(),
  type: absenceTypeSchema,
  startDate: z.iso.date(),
  endDate: z.iso.date().nullable(),
  decisionComment: z.string().nullable().optional(),
});
export type AbsenceDecisionPayload = z.infer<typeof absenceDecisionPayloadSchema>;

/** Внутреннее событие утреннего напоминания от BullMQ-воркера для `notifications`. */
export const absenceReminderPayloadSchema = z.object({
  absenceId: z.uuid(),
  userId: z.uuid(),
  type: absenceTypeSchema,
  startDate: z.iso.date(),
  endDate: z.iso.date().nullable(),
  urgency: z.enum(['normal', 'urgent']),
  /** Держатели `absence.approve` в области сотрудника (без самого `userId`). */
  recipientIds: z.array(z.uuid()),
  /** Включено ли напоминание сотруднику в `absences.settings`. */
  notifyEmployee: z.boolean(),
});
export type AbsenceReminderPayload = z.infer<typeof absenceReminderPayloadSchema>;
