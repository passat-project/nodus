import { ErrorCode, ui, type MeetingResource } from '@nodus/contracts';

import { occurrences, type MeetingSeries, type Occurrence } from './meeting-series.js';
import {
  MockResourceError,
  type MockActor,
  type ResourcesMockStore,
} from './resources-mock-store.js';

export function meetingResources(
  item: Occurrence,
  store: ResourcesMockStore,
  actor: MockActor,
): MeetingResource[] {
  const { series, occurrenceStart, body } = item;
  if (body.resources.length === 0) return [];
  const saved = series.bookings.get(occurrenceStart);
  const catalog = store.listResources(actor, { includeArchived: true });
  return body.resources.map((input) => {
    const id = saved?.get(input.resourceId);
    const booking = id ? store.getBooking(actor, id) : null;
    return {
      ...input,
      customFields: booking?.customFields ?? {},
      bookingId: id ?? null,
      status: booking?.status ?? (id === null ? 'skipped' : 'outside_horizon'),
      resourceName:
        booking?.resourceName ?? catalog.find((r) => r.id === input.resourceId)?.name ?? '',
      linkedChildBooking: booking?.linkedChildBooking ?? null,
    };
  });
}

export function releaseSlots(
  series: MeetingSeries,
  store: ResourcesMockStore,
  actor: MockActor,
  matches: (stamp: string) => boolean,
) {
  for (const [stamp, bookings] of series.bookings) {
    if (!matches(stamp)) continue;
    for (const id of bookings.values()) {
      if (!id) continue;
      const { status } = store.getBooking(actor, id);
      if (status === 'confirmed' || status === 'pending') store.cancelBooking(actor, id);
    }
    series.bookings.delete(stamp);
  }
}

export function reserveSlots(
  series: MeetingSeries,
  store: ResourcesMockStore,
  actor: MockActor,
  single?: Occurrence,
) {
  const catalog = store.listResources(actor);
  const types = store.listTypes(actor);
  for (const { body, occurrenceStart } of single ? [single] : occurrences(series)) {
    if (!body.resources.length || series.bookings.has(occurrenceStart)) continue;
    const ids = new Map<string, string | null>();
    for (const resource of body.resources) {
      const { resourceId, withLinked, linkedResourceId, customFields } = resource;
      const selected = catalog.find((r) => r.id === resourceId);
      const type = types.find((t) => t.id === selected?.typeId);
      const linked = types.find((t) => t.id === type?.linkedResourceTypeId);
      if (
        !type?.viewer.canBook ||
        selected?.status !== 'available' ||
        (withLinked
          ? !linked?.viewer.canBook
          : type.linkedResourceTypeId && !type.linkedResourceOptional)
      ) {
        throw new MockResourceError(
          409,
          ErrorCode.RESOURCE_UNAVAILABLE,
          ui.calendar.meetings.resourceUnavailable,
        );
      }
      try {
        const { booking } = store.createBooking(
          actor,
          {
            selection: { mode: 'resource', resourceId },
            withLinked,
            linkedResourceId,
            customFields,
            startsAt: body.startsAt,
            endsAt: body.endsAt,
            holderUserId: series.organizer.id,
            title:
              body.visibility === 'private' ? ui.calendar.meetings.privatePlaceholder : body.title,
            hideDetails: body.visibility === 'private',
          },
          series.id,
        );
        ids.set(resourceId, booking.id);
      } catch (e) {
        if (
          !(e instanceof MockResourceError) ||
          e.code !== ErrorCode.RESOURCE_BOOKING_CONFLICT ||
          !body.recurrence ||
          body.conflictPolicy !== 'skip'
        )
          throw e;
        ids.set(resourceId, null);
      }
    }
    series.bookings.set(occurrenceStart, ids);
  }
}
