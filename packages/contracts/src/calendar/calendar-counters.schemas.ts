import { z } from 'zod';

import { unreadBucketsSchema } from '../chat/unread-buckets.schemas.js';
import { userRefSchema } from '../directory/user-ref.schema.js';
import { meetingVisibilitySchema } from './meeting.schemas.js';
import { recurrenceRuleSchema } from './recurrence.js';
import { resourceBookingSchema } from './resource-booking.schemas.js';

/**
 * Единые счётчики модуля «Календарь» (`GET /api/v1/calendar/counters`, #1495, #1416):
 * - `buckets` — суммарный 4-уровневый счётчик на пункт «Календарь» левой рейки;
 * - `invitations` — будущие неотвеченные приглашения на встречи (вкладка «Календарь» и кнопка «Приглашения»);
 * - `requests` — ожидающие согласования брони ресурсов (вкладка «Ресурсы» и кнопка «Заявки»);
 * - `canReviewRequests` — имеет ли пользователь право согласовывать хотя бы один ресурс.
 */
export const calendarCountersSchema = z
  .object({
    buckets: unreadBucketsSchema,
    invitations: unreadBucketsSchema,
    requests: unreadBucketsSchema,
    canReviewRequests: z.boolean(),
  })
  .strict();

export type CalendarCounters = z.infer<typeof calendarCountersSchema>;

/** Строка модального окна «Приглашения» (повторяющаяся серия сворачивается в 1 ближайшую строку). */
export const calendarInvitationItemSchema = z
  .object({
    eventId: z.uuid(),
    occurrenceStart: z.iso.datetime(),
    title: z.string(),
    startsAt: z.iso.datetime(),
    endsAt: z.iso.datetime(),
    allDay: z.boolean(),
    visibility: meetingVisibilitySchema,
    repeating: z.boolean(),
    recurrence: recurrenceRuleSchema.nullable(),
    organizer: userRefSchema,
    attendeesCount: z.number().int().min(1),
    resourceNames: z.array(z.string()),
    /** Признак срочности (начало в пределах 1 рабочего дня, красный уровень). */
    urgent: z.boolean(),
  })
  .strict();

export type CalendarInvitationItem = z.infer<typeof calendarInvitationItemSchema>;

/** Ответ `GET /api/v1/calendar/invitations` — список будущих неотвеченных приглашений пользователя. */
export const calendarInvitationsResponseSchema = z
  .object({
    items: z.array(calendarInvitationItemSchema),
  })
  .strict();

export type CalendarInvitationsResponse = z.infer<typeof calendarInvitationsResponseSchema>;

/** Строка модального окна «Заявки на ресурсы» (ожидающая согласования бронь + признак срочности). */
export const resourceApprovalRequestItemSchema = z
  .object({
    booking: resourceBookingSchema,
    /** Признак срочности (начало ≤ 1 рабочего дня либо ожидание решения > 24 ч, красный уровень). */
    urgent: z.boolean(),
  })
  .strict();

export type ResourceApprovalRequestItem = z.infer<typeof resourceApprovalRequestItemSchema>;

/** Ответ `GET /api/v1/resources/approval-requests` — очередь заявок ответственного за ресурсы. */
export const resourceApprovalRequestsResponseSchema = z
  .object({
    items: z.array(resourceApprovalRequestItemSchema),
    canReview: z.boolean(),
  })
  .strict();

export type ResourceApprovalRequestsResponse = z.infer<
  typeof resourceApprovalRequestsResponseSchema
>;
