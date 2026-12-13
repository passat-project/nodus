import {
  ErrorCode,
  expandRecurrence,
  ui,
  type CalendarWindow,
  type CreateMeetingBody,
  type MeetingAttendee,
  type MeetingInterval,
  type UserRef,
} from '@nodus/contracts';

import { demoUserListItems } from '../../../../shared/mocks/data/users.js';
import { intervalsOverlap, MockResourceError, type MockActor } from './resources-mock-seed.js';

type Replies = Map<string, Pick<MeetingAttendee, 'status' | 'comment'>>;
interface Exception {
  patch?: Partial<CreateMeetingBody>;
  replies?: Replies;
  cancelledAt?: string;
  reason?: string;
}
export interface MeetingSeries {
  id: string;
  organizer: UserRef;
  body: CreateMeetingBody;
  replies: Replies;
  exceptions: Map<string, Exception>;
  /** Исходное начало → ресурс → бронь (null для пропущенной даты серии). */
  bookings: Map<string, Map<string, string | null>>;
  /** Общий чат встречи: создаётся первым «Обсудить в чате», один на серию. */
  chatId?: string;
  cancelledAt?: string;
  reason?: string;
}
export interface Occurrence {
  series: MeetingSeries;
  occurrenceStart: string;
  body: CreateMeetingBody;
  cancelledAt: string | null;
  reason: string | null;
  attendees: MeetingAttendee[];
}

export function mockPerson(id: string, actor?: MockActor): UserRef {
  const user = demoUserListItems.find((u) => u.id === id);
  const name = actor?.id === id ? actor.displayName : ui.calendar.meetings.deleted;
  return { id, displayName: user?.displayName ?? name, avatarUrl: user?.avatarUrl ?? null };
}

export function notFound(): never {
  throw new MockResourceError(
    404,
    ErrorCode.CALENDAR_EVENT_NOT_FOUND,
    ui.calendar.meetings.missing,
  );
}

function intervals(body: CreateMeetingBody, window?: CalendarWindow): MeetingInterval[] {
  const { startsAt, endsAt, recurrence } = body;
  if (!recurrence) return [{ startsAt, endsAt }];
  return expandRecurrence({
    startsAt,
    durationMinutes: (Date.parse(endsAt) - Date.parse(startsAt)) / 60_000,
    rule: recurrence,
    window,
  }).occurrences;
}

function instance(series: MeetingSeries, period: MeetingInterval): Occurrence {
  const edit = series.exceptions.get(period.startsAt);
  const body = { ...series.body, ...period, ...edit?.patch };
  const ids = new Set([series.organizer.id, ...body.attendeeIds]);
  if (body.isCompanyEvent) {
    for (const id of series.replies.keys()) ids.add(id);
    for (const id of edit?.replies?.keys() ?? []) ids.add(id);
  }
  return {
    series,
    body,
    occurrenceStart: period.startsAt,
    cancelledAt: edit?.cancelledAt ?? series.cancelledAt ?? null,
    reason: edit?.reason ?? series.reason ?? null,
    attendees: [...ids].map((id) =>
      id === series.organizer.id
        ? { user: series.organizer, status: 'accepted', comment: null }
        : {
            user: mockPerson(id),
            ...(edit?.replies?.get(id) ??
              series.replies.get(id) ?? { status: 'pending', comment: null }),
          },
    ),
  };
}

export function occurrences(series: MeetingSeries, window?: CalendarWindow): Occurrence[] {
  const periods = intervals(series.body, window);
  // Перенос из другой недели должен попасть в новое окно даже без исходной даты в нём.
  const seen = new Set(periods.map((period) => period.startsAt));
  for (const [stamp, edit] of series.exceptions) {
    if (edit.patch?.startsAt && !seen.has(stamp))
      periods.push({ startsAt: stamp, endsAt: edit.patch.endsAt! });
  }
  return periods
    .map((period) => instance(series, period))
    .filter(
      ({ body, cancelledAt }) =>
        !cancelledAt &&
        (!window || intervalsOverlap(body.startsAt, body.endsAt, window.from, window.to)),
    );
}

export function occurrenceAt(series: MeetingSeries, stamp?: string): Occurrence {
  if (stamp) {
    const period = intervals(series.body, {
      from: stamp,
      to: new Date(Date.parse(stamp) + 1).toISOString(),
    }).find((item) => Date.parse(item.startsAt) === Date.parse(stamp));
    return period ? instance(series, period) : notFound();
  }
  const now = Date.now();
  const periods = intervals(series.body, {
    from: new Date(now).toISOString(),
    to: new Date(now + 366 * 86_400_000).toISOString(),
  });
  const next = periods.find(
    (period) =>
      !series.exceptions.get(period.startsAt)?.cancelledAt &&
      Date.parse(series.exceptions.get(period.startsAt)?.patch?.endsAt ?? period.endsAt) > now,
  );
  return instance(
    series,
    next ??
      intervals(series.body)[0] ?? { startsAt: series.body.startsAt, endsAt: series.body.endsAt },
  );
}

export function canEdit(series: MeetingSeries, actor: MockActor) {
  return (
    actor.id === series.organizer.id || (actor.canManageAll && series.body.visibility !== 'private')
  );
}

export function assertActive(entry: Occurrence) {
  if (entry.cancelledAt)
    throw new MockResourceError(
      409,
      ErrorCode.CALENDAR_EVENT_CANCELLED,
      ui.calendar.meetings.cancelled,
    );
}
