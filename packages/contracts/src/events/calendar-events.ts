import { z } from 'zod';

import { meetingRsvpSchema, meetingVisibilitySchema } from '../calendar/meeting.schemas.js';

export const CALENDAR_EVENTS = {
  EVENT_CHANGED: 'calendar.event_changed',
  INVITED: 'calendar.invited',
  EVENT_UPDATED: 'calendar.event_updated',
  EVENT_CANCELLED: 'calendar.event_cancelled',
  RSVP_CHANGED: 'calendar.rsvp_changed',
  REMINDER_TRIGGERED: 'calendar.reminder_triggered',
  RESOURCE_DETACHED: 'calendar.resource_detached',
  ACCESS_REVOKED: 'calendar.access_revoked',
  /** Изменён производственный календарь компании (год праздников и переносов, #2061). */
  WORK_CALENDAR_CHANGED: 'calendar.work_calendar_changed',
} as const;
export type CalendarEventType = (typeof CALENDAR_EVENTS)[keyof typeof CALENDAR_EVENTS];

/**
 * Событие потери доступа к встрече календаря (#1918): исключение участника,
 * снятие общекорпоративного статуса или перевод встречи в приватный режим.
 * Слушается модулем `notifications` для удаления прежних уведомлений и
 * обновления счётчика непрочитанных.
 */
export const calendarAccessRevokedPayloadSchema = z
  .object({
    eventId: z.uuid(),
    /** Конкретные пользователи, потерявшие доступ к встрече. */
    removedUserIds: z.array(z.uuid()),
    /**
     * Полный список пользователей, сохранивших доступ (передаётся при сужении
     * видимости встречи: `isCompanyEvent: true → false` или `visibility → 'private'`).
     * Все остальные получатели уведомлений по `eventId` подлежат очистке.
     */
    retainUserIds: z.array(z.uuid()).optional(),
    actorId: z.uuid().optional(),
  })
  .strict();
export type CalendarAccessRevokedPayload = z.infer<typeof calendarAccessRevokedPayloadSchema>;

/** Только этот сигнал идёт в WS. Список получателей остаётся на шлюзе. */
export const calendarChangedPayloadSchema = z
  .object({
    eventId: z.uuid(),
    change: z.enum(['created', 'updated', 'cancelled', 'rsvp', 'resources']),
    isCompanyEvent: z.boolean(),
    wasCompanyEvent: z.boolean().optional(),
    audience: z.array(z.uuid()),
  })
  .strict();
export type CalendarChangedPayload = z.infer<typeof calendarChangedPayloadSchema>;

export const calendarNotificationPayloadSchema = z
  .object({
    eventId: z.uuid(),
    occurrenceStart: z.iso.datetime().optional(),
    title: z.string().nullable(),
    visibility: meetingVisibilitySchema,
    startsAt: z.iso.datetime(),
    recipientIds: z.array(z.uuid()),
    actorId: z.uuid().optional(),
    reason: z.string().nullable().optional(),
    rsvpStatus: meetingRsvpSchema.optional(),
    resourceName: z.string().optional(),
  })
  .strict();
export type CalendarNotificationPayload = z.infer<typeof calendarNotificationPayloadSchema>;

/** Payload события обновления производственного календаря за год (#2061). */
export const workCalendarChangedPayloadSchema = z
  .object({
    year: z.number().int().min(2020).max(2100),
    actorId: z.uuid().optional(),
  })
  .strict();
export type WorkCalendarChangedPayload = z.infer<typeof workCalendarChangedPayloadSchema>;
