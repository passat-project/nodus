import {
  MEETING_LIMITS,
  shiftCalendarDate,
  type MeetingAvailability,
  type MeetingAvailabilityBody,
  type MeetingInterval,
  type Resource,
} from '@nodus/contracts';

import {
  mockAbsencesInWindow,
  mockAbsenceScope,
  toMockAbsenceDto,
} from '../../../../shared/absences/mocks/absences-mock-model.js';
import { isoToMinskParts, minskDateTimeToIso } from '../../lib/booking-timeline.js';
import type { MeetingsMockStore } from './meetings-mock-store.js';
import { intervalsOverlap, type MockActor } from './resources-mock-seed.js';

const overlaps = (a: MeetingInterval, b: MeetingInterval) =>
  intervalsOverlap(a.startsAt, a.endsAt, b.startsAt, b.endsAt);

/** Для пула занятость означает отсутствие свободного слота на всём интервале. */
function pool(
  candidates: Resource[],
  busy: Map<string, MeetingInterval[]>,
  q: MeetingAvailabilityBody,
) {
  const slots = candidates
    .filter((r) => r.status === 'available')
    .flatMap((r) =>
      Array.from({ length: r.quantity }, (_, i) => ({
        id: r.id,
        blocks: busy.get(`${r.id}:${i}`) ?? [],
      })),
    );
  const free = (period: MeetingInterval) =>
    slots.find((slot) => !slot.blocks.some((b) => overlaps(period, b)));
  const edges = [
    ...new Set([
      q.from,
      q.to,
      ...slots.flatMap((s) =>
        s.blocks.flatMap((b) => [b.startsAt, b.endsAt]).filter((at) => at > q.from && at < q.to),
      ),
    ]),
  ].sort();
  const blocks: MeetingInterval[] = [];
  for (let i = 1; i < edges.length; i++) {
    const period = { startsAt: edges[i - 1]!, endsAt: edges[i]! };
    if (!free(period)) blocks.push(period);
  }
  const selected = free(q);
  return { free, row: { resourceId: selected?.id ?? null, busy: blocks, available: !!selected } };
}

export function mockAvailability(
  store: MeetingsMockStore,
  actor: MockActor,
  q: MeetingAvailabilityBody,
): MeetingAvailability {
  const window = store.window(q);
  const exclude = (entry: (typeof window)[number]) =>
    entry.series.id === q.excludeEventId && entry.occurrenceStart === q.excludeOccurrenceStart;
  const excluded = new Set(
    window.find(exclude)?.series.bookings.get(q.excludeOccurrenceStart!)?.values(),
  );
  const first = isoToMinskParts(q.from).date;
  const last = isoToMinskParts(q.to).date;
  const scope = mockAbsenceScope();
  const absences = actor.canReadDirectory
    ? mockAbsencesInWindow(first, last).filter((r) => r.status === 'confirmed')
    : [];
  const users = [...new Set([actor.id, ...q.userIds])].map((userId) => ({
    userId,
    busy: window
      .filter(
        (entry) =>
          !exclude(entry) &&
          entry.attendees.some((a) => a.user.id === userId && a.status !== 'declined'),
      )
      .map(({ body }) => ({ startsAt: body.startsAt, endsAt: body.endsAt })),
    absences: absences
      .filter((r) => r.userId === userId)
      .map((r) => {
        const hourly = r.startDate === r.endDate && r.startTime && r.endTime;
        return {
          type: toMockAbsenceDto(r, scope).type,
          endDate: r.endDate,
          startsAt: minskDateTimeToIso(r.startDate, hourly ? r.startTime! : '00:00'),
          endsAt: hourly
            ? minskDateTimeToIso(r.startDate, r.endTime!)
            : r.endDate
              ? minskDateTimeToIso(shiftCalendarDate(r.endDate, 1), '00:00')
              : q.to,
        };
      }),
  }));
  const catalog = store.resources.listResources(actor);
  const types = store.resources.listTypes(actor);
  const busy = new Map<string, MeetingInterval[]>();
  for (const b of store.resources.listBookings(actor, q.from, q.to)) {
    if (
      excluded.has(b.id) ||
      excluded.has(b.linkedParentBookingId ?? '') ||
      b.status === 'returned'
    )
      continue;
    const key = `${b.resourceId}:${b.slotIndex}`;
    const blocks = busy.get(key) ?? [];
    blocks.push({ startsAt: b.startsAt, endsAt: b.endsAt ?? q.to });
    busy.set(key, blocks);
  }
  const checks: ReturnType<typeof pool>[] = [];
  const resources = q.resources.map(({ resourceId, withLinked, linkedResourceId }) => {
    const main = catalog.find((r) => r.id === resourceId);
    const type = types.find((t) => t.id === main?.typeId);
    const primary = pool(main ? [main] : [], busy, q);
    checks.push(primary);
    const linked = withLinked
      ? pool(
          catalog.filter(
            (r) =>
              r.typeId === type?.linkedResourceTypeId &&
              (!linkedResourceId || r.id === linkedResourceId),
          ),
          busy,
          q,
        )
      : null;
    if (linked) checks.push(linked);
    return { ...primary.row, resourceId, linked: linked?.row ?? null };
  });
  const blocked = users.flatMap((u) => [...u.busy, ...u.absences]);
  const suggestedSlots: MeetingInterval[] = [];
  const duration = Date.parse(q.endsAt) - Date.parse(q.startsAt);
  for (
    let day = first;
    day <= last && suggestedSlots.length < MEETING_LIMITS.suggestions;
    day = shiftCalendarDate(day, 1)
  ) {
    if ([0, 6].includes(new Date(day).getUTCDay())) continue;
    const end = Math.min(Date.parse(minskDateTimeToIso(day, '20:00')), Date.parse(q.to));
    for (
      let t = Date.parse(minskDateTimeToIso(day, '08:00'));
      t + duration <= end;
      t += 30 * 60_000
    ) {
      if (t < Math.max(Date.parse(q.from), Date.now()) || t === Date.parse(q.startsAt)) continue;
      const slot = {
        startsAt: new Date(t).toISOString(),
        endsAt: new Date(t + duration).toISOString(),
      };
      if (blocked.some((b) => overlaps(slot, b)) || checks.some((c) => !c.free(slot))) continue;
      suggestedSlots.push(slot);
      if (suggestedSlots.length >= MEETING_LIMITS.suggestions) break;
    }
  }
  return { users, resources, suggestedSlots };
}
