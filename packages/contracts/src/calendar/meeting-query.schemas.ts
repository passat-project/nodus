import { z } from 'zod';

import { filterTreeQueryParam } from '../lists/filter-query.schemas.js';

import { absenceTypeSchema } from '../absences/absence-types.js';
import { userRefSchema } from '../directory/user-ref.schema.js';
import {
  MEETING_LIMITS,
  meetingIntervalSchema,
  meetingItemSchema,
  meetingResourceSelectionSchema,
  validMeetingResources,
} from './meeting.schemas.js';

const bounds = { from: z.iso.datetime(), to: z.iso.datetime() };
function inWindow({ from, to }: { from: string; to: string }, days: number) {
  const length = Date.parse(to) - Date.parse(from);
  return length > 0 && length <= days * 86_400_000;
}
const queryBoolean = z
  .union([z.boolean(), z.enum(['true', 'false'])])
  .transform((v) => v === true || v === 'true');
export const calendarWindowSchema = z
  .object(bounds)
  .refine((v) => inWindow(v, MEETING_LIMITS.windowDays));
export type CalendarWindow = z.infer<typeof calendarWindowSchema>;
export const listMeetingsQuerySchema = z
  .object({
    ...bounds,
    view: z.enum(['day', 'week', 'month', 'list']),
    includeMine: queryBoolean.optional(),
    includeCompany: queryBoolean.optional(),
    colleagueId: z.uuid().optional(),
    search: z.string().trim().max(MEETING_LIMITS.title).optional(),
    cursor: z.string().max(512).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
    /** Универсальное дерево условий фильтрации и/или сохранённый фильтр (#1319). */
    filterTree: filterTreeQueryParam.optional(),
    viewId: z.uuid().optional(),
  })
  .refine((v) => inWindow(v, MEETING_LIMITS.windowDays));
export type ListMeetingsQuery = z.infer<typeof listMeetingsQuerySchema>;
export const meetingDetailQuerySchema = z.object({ occurrenceStart: z.iso.datetime().optional() });
export const listMeetingsResponseSchema = z
  .object({
    items: z.array(meetingItemSchema),
    nextCursor: z.string().nullable(),
  })
  .strict();
export type ListMeetingsResponse = z.infer<typeof listMeetingsResponseSchema>;

export const meetingAvailabilityBodySchema = z
  .object({
    ...bounds,
    ...meetingIntervalSchema.shape,
    userIds: z.array(z.uuid()).max(MEETING_LIMITS.guests),
    resources: z
      .array(meetingResourceSelectionSchema)
      .max(MEETING_LIMITS.resources)
      .refine(validMeetingResources),
    excludeEventId: z.uuid().optional(),
    excludeOccurrenceStart: z.iso.datetime().optional(),
  })
  .strict()
  .refine(
    (v) =>
      inWindow(v, MEETING_LIMITS.availabilityDays) &&
      Date.parse(v.from) <= Date.parse(v.startsAt) &&
      Date.parse(v.startsAt) < Date.parse(v.endsAt) &&
      Date.parse(v.endsAt) <= Date.parse(v.to) &&
      !!v.excludeEventId === !!v.excludeOccurrenceStart,
  );
export type MeetingAvailabilityBody = z.infer<typeof meetingAvailabilityBodySchema>;
const busy = z.array(meetingIntervalSchema);
export const meetingAvailabilitySchema = z
  .object({
    users: z.array(
      z
        .object({
          userId: z.uuid(),
          busy,
          absences: z.array(
            meetingIntervalSchema.extend({
              type: absenceTypeSchema,
              endDate: z.iso.date().nullable(),
            }),
          ),
        })
        .strict(),
    ),
    resources: z.array(
      z
        .object({
          resourceId: z.uuid(),
          busy,
          available: z.boolean(),
          linked: z
            .object({
              resourceId: z.uuid().nullable(),
              busy,
              available: z.boolean(),
            })
            .strict()
            .nullable(),
        })
        .strict(),
    ),
    suggestedSlots: z.array(meetingIntervalSchema).max(MEETING_LIMITS.suggestions),
  })
  .strict();
export type MeetingAvailability = z.infer<typeof meetingAvailabilitySchema>;

export const calendarDeadlinesSchema = z
  .object({
    items: z
      .array(
        z
          .object({
            id: z.uuid(),
            number: z.number().int(),
            title: z.string(),
            deadline: z.iso.datetime(),
          })
          .strict(),
      )
      .max(200),
  })
  .strict();
export type CalendarDeadlines = z.infer<typeof calendarDeadlinesSchema>;
export const calendarBirthdaysSchema = z
  .object({
    items: z.array(z.object({ date: z.iso.date(), user: userRefSchema.strict() }).strict()),
  })
  .strict();
export type CalendarBirthdays = z.infer<typeof calendarBirthdaysSchema>;
