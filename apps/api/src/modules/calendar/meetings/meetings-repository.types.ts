import { Prisma } from '../../../generated/prisma/client.js';

/** Строит `where`-фильтр для выборки встреч, потенциально пересекающих окно `[from, to)`. */
export function buildFindInWindowWhere(
  from: Date,
  to: Date,
  options: { userIds: readonly string[]; includeCompany: boolean },
): Prisma.CalendarEventWhereInput | null {
  const audienceFilters: Prisma.CalendarEventWhereInput[] = [];
  if (options.userIds.length > 0) {
    const uniqueIds = [...new Set(options.userIds)];
    audienceFilters.push(
      { organizerId: { in: uniqueIds } },
      { attendees: { some: { userId: { in: uniqueIds } } } },
      {
        exceptions: {
          some: { overrideAttendeesSet: true, overrideAttendeeIds: { hasSome: uniqueIds } },
        },
      },
    );
  }
  if (options.includeCompany) {
    audienceFilters.push(
      { isCompanyEvent: true },
      { exceptions: { some: { overrideIsCompanyEvent: true } } },
    );
  }
  if (audienceFilters.length === 0) return null;

  return {
    cancelledAt: null,
    AND: [
      { OR: audienceFilters },
      {
        OR: [
          { recurrenceJson: { equals: Prisma.DbNull }, startsAt: { lt: to }, endsAt: { gt: from } },
          {
            recurrenceJson: { not: Prisma.DbNull },
            startsAt: { lt: to },
            OR: [
              { recurrenceUntil: null },
              { recurrenceUntil: { gte: new Date(from.getTime() - 32 * 86_400_000) } },
            ],
          },
          {
            exceptions: {
              some: {
                isCancelled: false,
                overrideStartsAt: { lt: to },
                overrideEndsAt: { gt: from },
              },
            },
          },
        ],
      },
    ],
  };
}

/** Стандартное включение связей встречи: участники и исключения серии. */
export const EVENT_INCLUDE = {
  attendees: { orderBy: [{ userId: 'asc' as const }] },
  exceptions: { orderBy: [{ occurrenceStart: 'asc' as const }] },
} satisfies Prisma.CalendarEventInclude;

/** Встреча календаря со всеми участниками и исключениями. */
export type CalendarEventWithRelations = Prisma.CalendarEventGetPayload<{
  include: typeof EVENT_INCLUDE;
}>;

/** Заблокированная строка исключения для безопасного обновления `override_rsvp_json`. */
export interface LockedExceptionRow {
  id: string;
  override_rsvp_json: unknown;
}

/** Узкая проекция брони ресурса для отображения в карточке/списке встреч (без тяжёлых JSONB типа). */
export const MEETING_BOOKING_SELECT = {
  id: true,
  eventId: true,
  eventOccurrenceStart: true,
  resourceId: true,
  startsAt: true,
  status: true,
  customFields: true,
  resource: { select: { name: true } },
  linkedChildBookings: {
    select: {
      id: true,
      resourceId: true,
      status: true,
      resource: { select: { name: true, ownerUserId: true } },
    },
  },
} satisfies Prisma.ResourceBookingSelect;

/** Узкая строка брони ресурса для сборки `MeetingResource[]`. */
export type MeetingResourceBookingSlice = Prisma.ResourceBookingGetPayload<{
  select: typeof MEETING_BOOKING_SELECT;
}>;

/** Узкая проекция активных броней встречи (`pending`/`confirmed`) для FOR UPDATE локов и снятия броней. */
export const MEETING_BOOKING_LOCK_SELECT = {
  id: true,
  resourceId: true,
  status: true,
  eventOccurrenceStart: true,
  startsAt: true,
  linkedChildBookings: {
    where: { status: { in: ['pending', 'confirmed'] } },
    select: { resourceId: true },
  },
} satisfies Prisma.ResourceBookingSelect;

/** Узкая строка активной брони встречи для расчёта блокировок и отмены. */
export type MeetingBookingLockSlice = Prisma.ResourceBookingGetPayload<{
  select: typeof MEETING_BOOKING_LOCK_SELECT;
}>;
