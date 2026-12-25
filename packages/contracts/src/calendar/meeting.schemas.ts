import { z } from 'zod';

import { customFieldValuesInputSchema } from '../custom-fields/custom-field-values.js';
import { userRefSchema } from '../directory/user-ref.schema.js';
import { recurrenceRuleSchema } from './recurrence.js';
import {
  linkedChildBookingSummarySchema,
  resourceBookingScopeSchema,
  resourceBookingStatusSchema,
} from './resource-booking.schemas.js';

export const MEETING_LIMITS = {
  title: 200,
  description: 10_000,
  guests: 30,
  resources: 10,
  reminders: 3,
  windowDays: 93,
  availabilityDays: 14,
  /** Максимальная длительность одной встречи в днях (защита от DoS при развороте серий). */
  maxDurationDays: 31,
  suggestions: 5,
} as const;

export const meetingRsvpSchema = z.enum(['pending', 'accepted', 'tentative', 'declined']);
export type MeetingRsvp = z.infer<typeof meetingRsvpSchema>;
export const meetingVisibilitySchema = z.enum(['default', 'private']);

export const meetingIntervalSchema = z
  .object({
    startsAt: z.iso.datetime(),
    endsAt: z.iso.datetime(),
  })
  .strict();
export type MeetingInterval = z.infer<typeof meetingIntervalSchema>;

export const meetingResourceSelectionSchema = z
  .object({
    resourceId: z.uuid(),
    withLinked: z.boolean(),
    /** null при withLinked означает подбор любого свободного связанного ресурса. */
    linkedResourceId: z.uuid().nullable(),
  })
  .strict();
export const meetingResourceInputSchema = meetingResourceSelectionSchema.extend({
  customFields: customFieldValuesInputSchema,
});
export type MeetingResourceInput = z.infer<typeof meetingResourceInputSchema>;

export function validMeetingResources(items: z.infer<typeof meetingResourceSelectionSchema>[]) {
  const ids = new Set<string>();
  for (const item of items) {
    if (!item.withLinked && item.linkedResourceId) return false;
    for (const id of [item.resourceId, item.linkedResourceId]) {
      if (!id) continue;
      if (ids.has(id)) return false;
      ids.add(id);
    }
  }
  return true;
}

const title = z.string().trim().min(1).max(MEETING_LIMITS.title);
const reminders = z
  .array(z.number().int().min(0).max(30_000))
  .max(MEETING_LIMITS.reminders)
  .refine((v) => new Set(v).size === v.length);
const fields = {
  title,
  description: z.string().trim().max(MEETING_LIMITS.description).nullable(),
  ...meetingIntervalSchema.shape,
  allDay: z.boolean(),
  recurrence: recurrenceRuleSchema.nullable(),
  isCompanyEvent: z.boolean(),
  visibility: meetingVisibilitySchema,
  reminderMinutes: reminders,
};
const input = z
  .object({
    ...fields,
    attendeeIds: z
      .array(z.uuid())
      .max(MEETING_LIMITS.guests)
      .refine((v) => new Set(v).size === v.length),
    resources: z
      .array(meetingResourceInputSchema)
      .max(MEETING_LIMITS.resources)
      .refine(validMeetingResources),
    conflictPolicy: z.enum(['fail', 'skip']).optional(),
  })
  .strict();

/** Общая проверка интервала, длительности, окончания повторов и приватности встречи. */
function checkMeeting(
  body: Partial<z.infer<typeof input>> & { scope?: string },
  ctx: z.RefinementCtx,
) {
  const { startsAt, endsAt, recurrence } = body;
  const startMs = startsAt ? Date.parse(startsAt) : Number.NaN;
  const endMs = endsAt ? Date.parse(endsAt) : Number.NaN;
  if (!!startsAt !== !!endsAt || (startsAt && endsAt && endMs <= startMs)) {
    ctx.addIssue({ code: 'custom', path: ['endsAt'], message: 'Укажите корректный интервал' });
  } else if (startsAt && endsAt && endMs - startMs > MEETING_LIMITS.maxDurationDays * 86_400_000) {
    ctx.addIssue({
      code: 'custom',
      path: ['endsAt'],
      message: 'Слишком большая длительность встречи',
    });
  }
  // Для правки одного вхождения (`scope: 'this'`) перенос за `until` серии допустим.
  if (
    body.scope !== 'this' &&
    startsAt &&
    recurrence?.until &&
    Date.parse(recurrence.until) < startMs
  ) {
    ctx.addIssue({ code: 'custom', path: ['recurrence'], message: 'Проверьте окончание повторов' });
  }
  if (body.isCompanyEvent && body.visibility === 'private') {
    ctx.addIssue({
      code: 'custom',
      path: ['visibility'],
      message: 'Событие компании не может быть личным',
    });
  }
}

export const createMeetingBodySchema = input.superRefine(checkMeeting);
export type CreateMeetingBody = z.infer<typeof createMeetingBodySchema>;

/** occurrenceStart всегда указывает на исходную дату, даже после переноса одного дня. */
const target = {
  occurrenceStart: z.iso.datetime(),
  scope: resourceBookingScopeSchema,
};
export const updateMeetingBodySchema = input
  .partial()
  .extend(target)
  .superRefine(checkMeeting)
  .refine((v) =>
    Object.keys(v).some((key) => key in fields || key === 'resources' || key === 'attendeeIds'),
  );
export type UpdateMeetingBody = z.infer<typeof updateMeetingBodySchema>;
export const cancelMeetingBodySchema = z
  .object({
    ...target,
    reason: z.string().trim().max(500).optional(),
  })
  .strict();
export type CancelMeetingBody = z.infer<typeof cancelMeetingBodySchema>;
export const respondMeetingBodySchema = z
  .object({
    ...target,
    scope: z.enum(['this', 'all']),
    status: meetingRsvpSchema.exclude(['pending']),
    comment: z.string().trim().max(300).optional(),
  })
  .strict();
export type RespondMeetingBody = z.infer<typeof respondMeetingBodySchema>;
/**
 * «Обсудить в чате» (`POST /calendar/events/:id/chat`): общий чат встречи — один на серию.
 * Первое обращение создаёт его из участников и первым сообщением кладёт ссылку на это
 * вхождение; дальше возвращается тот же чат, приглашённые позже добавляются в состав.
 */
export const meetingChatBodySchema = z.object({ occurrenceStart: target.occurrenceStart }).strict();
export type MeetingChatBody = z.infer<typeof meetingChatBodySchema>;

/** В чужой сетке нет идентификатора события, состава и названия. Администратору доступна отмена. */
export const meetingBusySchema = meetingIntervalSchema.extend({
  opaqueBusy: z.literal(true),
  id: z.uuid().optional(),
  occurrenceStart: target.occurrenceStart.optional(),
  repeating: z.boolean().optional(),
  canAdminCancel: z.literal(true).optional(),
});
export const meetingSummarySchema = meetingIntervalSchema.extend({
  opaqueBusy: z.literal(false),
  id: z.uuid(),
  occurrenceStart: target.occurrenceStart,
  title,
  allDay: z.boolean(),
  repeating: z.boolean(),
  isCompanyEvent: z.boolean(),
  visibility: meetingVisibilitySchema,
  locationLabel: z.string().nullable(),
  rsvpStatus: meetingRsvpSchema.nullable(),
  isOrganizer: z.boolean(),
  canEdit: z.boolean(),
});
export type MeetingSummary = z.infer<typeof meetingSummarySchema>;
export const meetingItemSchema = z.discriminatedUnion('opaqueBusy', [
  meetingBusySchema,
  meetingSummarySchema,
]);
export type MeetingItem = z.infer<typeof meetingItemSchema>;

export const meetingAttendeeSchema = z
  .object({
    user: userRefSchema,
    status: meetingRsvpSchema,
    comment: z.string().nullable(),
  })
  .strict();
export type MeetingAttendee = z.infer<typeof meetingAttendeeSchema>;

export const meetingResourceSchema = meetingResourceInputSchema.extend({
  resourceName: z.string(),
  bookingId: z.uuid().nullable(),
  status: z.union([resourceBookingStatusSchema, z.enum(['skipped', 'outside_horizon'])]),
  linkedChildBooking: linkedChildBookingSummarySchema.nullable(),
});
export type MeetingResource = z.infer<typeof meetingResourceSchema>;
export const meetingSchema = meetingSummarySchema.extend({
  ...fields,
  organizer: userRefSchema,
  attendees: z.array(meetingAttendeeSchema),
  resources: z.array(meetingResourceSchema),
  cancelledAt: z.iso.datetime().nullable(),
  cancellationReason: z.string().nullable(),
});
export type Meeting = z.infer<typeof meetingSchema>;
export const meetingDetailSchema = z.discriminatedUnion('opaqueBusy', [
  meetingBusySchema,
  meetingSchema,
]);
export type MeetingDetail = z.infer<typeof meetingDetailSchema>;
