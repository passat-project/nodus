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
} as const;
export type CalendarEventType = (typeof CALENDAR_EVENTS)[keyof typeof CALENDAR_EVENTS];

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
