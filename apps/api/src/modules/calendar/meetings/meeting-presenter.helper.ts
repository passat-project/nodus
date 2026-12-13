import type {
  Meeting,
  MeetingAttendee,
  MeetingResource,
  MeetingSummary,
  UserRef,
} from '@nodus/contracts';

import { canEditMeeting, type ResolvedOccurrence } from './meeting-occurrence.helper.js';
import type { MeetingResourceBookingSlice } from './meetings.repository.js';

/** Выбирает активную дочернюю бронь связанного ресурса (или первую, если все завершены). */
function activeLinkedChild(
  children: MeetingResourceBookingSlice['linkedChildBookings'],
): MeetingResourceBookingSlice['linkedChildBookings'][number] | null {
  return (
    children.find((c) => c.status === 'confirmed' || c.status === 'pending') ?? children[0] ?? null
  );
}

/** Собирает DTO привязанных ресурсов (`MeetingResource[]`) для конкретного вхождения. */
export function buildMeetingResourcesDto(
  occ: ResolvedOccurrence,
  bookings: readonly MeetingResourceBookingSlice[],
  resourceNames: ReadonlyMap<string, string>,
): MeetingResource[] {
  if (occ.resources.length === 0) return [];
  const occMs = Date.parse(occ.occurrenceStart);
  const eventBookings = bookings.filter(
    (b) =>
      b.eventId === occ.event.id &&
      (b.eventOccurrenceStart ? b.eventOccurrenceStart.getTime() === occMs : true),
  );
  return occ.resources.map((input) => {
    // Предпочитаем активную бронь (pending/confirmed), иначе последнюю (cancelled/rejected).
    const matching = eventBookings.filter((b) => b.resourceId === input.resourceId);
    const active = matching.find((b) => b.status === 'confirmed' || b.status === 'pending');
    const booking = active ?? matching[0] ?? null;
    const child = booking ? activeLinkedChild(booking.linkedChildBookings) : null;
    const status: MeetingResource['status'] = booking
      ? (booking.status as MeetingResource['status'])
      : occ.skippedResourceIds.has(input.resourceId)
        ? 'skipped'
        : occ.detachedResourceIds.has(input.resourceId)
          ? 'cancelled'
          : 'outside_horizon';
    return {
      ...input,
      customFields:
        (booking?.customFields as Record<string, never> | undefined) ?? input.customFields,
      resourceName: booking?.resource.name ?? resourceNames.get(input.resourceId) ?? '',
      bookingId: booking?.id ?? null,
      status,
      linkedChildBooking: child
        ? {
            id: child.id,
            resourceId: child.resourceId,
            resourceName: child.resource.name,
            ownerUserId: child.resource.ownerUserId ?? null,
            status: child.status as 'pending' | 'confirmed' | 'returned' | 'rejected' | 'cancelled',
          }
        : null,
    };
  });
}

/** Собирает краткое DTO вхождения (`MeetingSummary`) для сетки и списка. */
export function buildMeetingSummaryDto(
  occ: ResolvedOccurrence,
  actorId: string,
  canManageAll: boolean,
  resourcesDto: readonly MeetingResource[],
): MeetingSummary {
  const activeLocation = resourcesDto.find(
    (r) => r.status === 'confirmed' || r.status === 'pending',
  );
  return {
    opaqueBusy: false,
    id: occ.event.id,
    occurrenceStart: occ.occurrenceStart,
    startsAt: occ.startsAt,
    endsAt: occ.endsAt,
    allDay: occ.allDay,
    title: occ.title,
    repeating: Boolean(occ.recurrence),
    isCompanyEvent: occ.isCompanyEvent,
    visibility: occ.visibility,
    locationLabel: activeLocation?.resourceName ?? null,
    rsvpStatus: occ.attendees.find((a) => a.userId === actorId)?.status ?? null,
    isOrganizer: occ.event.organizerId === actorId,
    canEdit: canEditMeeting(
      { organizerId: occ.event.organizerId, visibility: occ.visibility },
      actorId,
      canManageAll,
    ),
  };
}

/** Собирает полное DTO встречи (`Meeting`) для карточки и ответов мутаций. */
export function buildMeetingDetailDto(
  occ: ResolvedOccurrence,
  actorId: string,
  canManageAll: boolean,
  users: ReadonlyMap<string, UserRef>,
  deletedLabel: string,
  resourcesDto: MeetingResource[],
): Meeting {
  const refOf = (id: string): UserRef =>
    users.get(id) ?? { id, displayName: deletedLabel, avatarUrl: null };
  const attendees: MeetingAttendee[] = occ.attendees.map((a) => ({
    user: refOf(a.userId),
    status: a.status,
    // Причину отказа видят только сам участник и организатор встречи.
    comment: a.userId === actorId || occ.event.organizerId === actorId ? a.comment : null,
  }));
  return {
    ...buildMeetingSummaryDto(occ, actorId, canManageAll, resourcesDto),
    description: occ.description,
    recurrence: occ.recurrence,
    reminderMinutes: occ.reminderMinutes,
    organizer: refOf(occ.event.organizerId),
    attendees,
    resources: resourcesDto,
    cancelledAt: occ.cancelledAt,
    cancellationReason: occ.cancellationReason,
  };
}
