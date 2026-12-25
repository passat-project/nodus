import {
  ErrorCode,
  createMeetingBodySchema,
  ui,
  type CalendarWindow,
  type CancelMeetingBody,
  type CreateMeetingBody,
  type ListMeetingsQuery,
  type ListMeetingsResponse,
  type Meeting,
  type MeetingChatBody,
  type MeetingDetail,
  type MeetingItem,
  type MeetingSummary,
  type RespondMeetingBody,
  type UpdateMeetingBody,
} from '@nodus/contracts';

import { meetingChat } from './meeting-chat-mock.js';
import { meetingResources, releaseSlots, reserveSlots } from './meeting-resources.js';
import {
  assertActive,
  canEdit,
  mockPerson,
  notFound,
  occurrenceAt,
  occurrences,
  type MeetingSeries,
  type Occurrence,
} from './meeting-series.js';
import {
  MockResourceError,
  type MockActor,
  type ResourcesMockStore,
} from './resources-mock-store.js';

function checkAccess(actor: MockActor, body: CreateMeetingBody) {
  if (body.isCompanyEvent && !(actor.canPublish || actor.canManageAll)) {
    throw new MockResourceError(
      403,
      ErrorCode.CALENDAR_COMPANY_EVENT_FORBIDDEN,
      ui.calendar.meetings.companyEvent,
    );
  }
}

const byTime = (a: Occurrence, b: Occurrence) =>
  a.body.startsAt.localeCompare(b.body.startsAt) ||
  a.series.id.localeCompare(b.series.id) ||
  a.occurrenceStart.localeCompare(b.occurrenceStart);

/** Дополнительные поля приватного слота, позволяющие администратору отменить вхождение или серию. */
function adminOpaqueBusy(entry: Occurrence) {
  return {
    id: entry.series.id,
    occurrenceStart: entry.occurrenceStart,
    repeating: Boolean(entry.body.recurrence),
    canAdminCancel: true as const,
  };
}

export class MeetingsMockStore {
  private series = new Map<string, MeetingSeries>();
  constructor(readonly resources: ResourcesMockStore) {}

  private get(id: string) {
    return this.series.get(id) ?? notFound();
  }

  window(range: CalendarWindow) {
    return [...this.series.values()].flatMap((row) => occurrences(row, range)).sort(byTime);
  }

  private summary(actor: MockActor, entry: Occurrence): MeetingSummary {
    const { series, body, occurrenceStart, attendees } = entry;
    const locations = meetingResources(entry, this.resources, actor).filter(
      (r) => r.status === 'confirmed' || r.status === 'pending',
    );
    return {
      opaqueBusy: false,
      id: series.id,
      occurrenceStart,
      startsAt: body.startsAt,
      endsAt: body.endsAt,
      allDay: body.allDay,
      title: body.title,
      visibility: body.visibility,
      repeating: !!body.recurrence,
      isCompanyEvent: body.isCompanyEvent,
      locationLabel: locations[0]?.resourceName ?? null,
      rsvpStatus: attendees.find((a) => a.user.id === actor.id)?.status ?? null,
      isOrganizer: series.organizer.id === actor.id,
      canEdit: canEdit(series, actor),
    };
  }

  list(actor: MockActor, query: ListMeetingsQuery): ListMeetingsResponse {
    const items: MeetingItem[] = [];
    const search = query.search?.trim().toLowerCase();
    for (const entry of this.window(query)) {
      const { body, attendees } = entry;
      const mine = attendees.some((a) => a.user.id === actor.id);
      const colleague = attendees.some(
        (a) => a.user.id === query.colleagueId && a.status !== 'declined',
      );
      if (
        body.isCompanyEvent
          ? query.includeCompany === false
          : !(mine && query.includeMine !== false)
      ) {
        if (!colleague || body.isCompanyEvent || mine) continue;
        if (!search)
          items.push({
            opaqueBusy: true,
            startsAt: body.startsAt,
            endsAt: body.endsAt,
            ...(actor.canManageAll && body.visibility === 'private' ? adminOpaqueBusy(entry) : {}),
          });
        continue;
      }
      if (!search || body.title.toLowerCase().includes(search))
        items.push(this.summary(actor, entry));
    }
    if (query.view !== 'list') return { items, nextCursor: null };
    const start = Number(query.cursor) || 0;
    const end = start + (query.limit ?? 50);
    return { items: items.slice(start, end), nextCursor: end < items.length ? String(end) : null };
  }

  detail(actor: MockActor, id: string, stamp?: string): MeetingDetail {
    const entry = occurrenceAt(this.get(id), stamp);
    const { body, attendees } = entry;
    if (!attendees.some((a) => a.user.id === actor.id) && !body.isCompanyEvent) {
      if (!actor.canManageAll) return notFound();
      if (body.visibility === 'private') {
        return {
          opaqueBusy: true,
          startsAt: body.startsAt,
          endsAt: body.endsAt,
          ...adminOpaqueBusy(entry),
        };
      }
    }
    return this.present(actor, entry);
  }

  private present(actor: MockActor, entry: Occurrence): Meeting {
    const { body, series, attendees, cancelledAt, reason } = entry;
    return {
      ...this.summary(actor, entry),
      organizer: series.organizer,
      attendees: attendees.map((a) =>
        a.user.id === actor.id || series.organizer.id === actor.id ? a : { ...a, comment: null },
      ),
      description: body.description,
      recurrence: body.recurrence,
      reminderMinutes: body.reminderMinutes,
      resources: meetingResources(entry, this.resources, actor),
      cancelledAt,
      cancellationReason: reason,
    };
  }

  create(actor: MockActor, body: CreateMeetingBody, id: string = crypto.randomUUID()) {
    checkAccess(actor, body);
    const series: MeetingSeries = {
      id,
      body,
      organizer: mockPerson(actor.id, actor),
      replies: new Map(),
      exceptions: new Map(),
      bookings: new Map(),
    };
    this.resources.bookForMeeting((draft) => reserveSlots(series, draft, actor));
    this.series.set(id, series);
    return this.present(actor, occurrenceAt(series, body.startsAt));
  }

  respond(
    actor: MockActor,
    id: string,
    { status, comment, scope, occurrenceStart }: RespondMeetingBody,
  ) {
    const series = this.get(id);
    const entry = occurrenceAt(series, occurrenceStart);
    assertActive(entry);
    if (
      actor.id === series.organizer.id ||
      (!entry.body.isCompanyEvent && !entry.attendees.some((a) => a.user.id === actor.id))
    )
      return notFound();
    const reply = { status, comment: status === 'declined' ? (comment ?? null) : null };
    if (scope === 'this' && series.body.recurrence) {
      const exception = series.exceptions.get(occurrenceStart) ?? {};
      (exception.replies ??= new Map()).set(actor.id, reply);
      series.exceptions.set(occurrenceStart, exception);
    } else {
      series.replies.set(actor.id, reply);
      for (const edit of series.exceptions.values()) edit.replies?.delete(actor.id);
    }
    return this.present(actor, occurrenceAt(series, occurrenceStart));
  }

  chat(actor: MockActor, id: string, { occurrenceStart }: MeetingChatBody) {
    return meetingChat(this.get(id), actor, occurrenceStart);
  }

  cancel(actor: MockActor, id: string, { scope, occurrenceStart, reason }: CancelMeetingBody) {
    const series = this.get(id);
    if (!actor.canManageAll && series.organizer.id !== actor.id) return notFound();
    const entry = occurrenceAt(series, occurrenceStart);
    assertActive(entry);
    const cancelledAt = new Date().toISOString();
    const all =
      !series.body.recurrence ||
      scope === 'all' ||
      (scope === 'following' && occurrenceStart === series.body.startsAt);
    this.resources.bookForMeeting((store) =>
      releaseSlots(
        series,
        store,
        actor,
        (stamp) =>
          all || stamp === occurrenceStart || (scope === 'following' && stamp > occurrenceStart),
      ),
    );
    if (all) Object.assign(series, { cancelledAt, reason });
    else if (scope === 'following') truncate(series, occurrenceStart);
    else
      series.exceptions.set(occurrenceStart, {
        ...series.exceptions.get(occurrenceStart),
        cancelledAt,
        reason,
      });
  }

  update(actor: MockActor, id: string, update: UpdateMeetingBody) {
    const original = structuredClone(this.get(id));
    const { occurrenceStart: stamp, scope, ...patch } = update;
    const current = occurrenceAt(original, stamp);
    assertActive(current);
    if (!canEdit(original, actor)) return notFound();
    const single = Boolean(original.body.recurrence && scope === 'this');
    // Для правки одного вхождения серии перенос за `until` допустим — валидируем без `recurrence`.
    const validated = createMeetingBodySchema.parse({
      ...current.body,
      ...patch,
      ...(single ? { recurrence: null } : {}),
    });
    const body = single ? { ...validated, recurrence: original.body.recurrence } : validated;
    checkAccess(actor, body);
    const split =
      original.body.recurrence && scope === 'following' && stamp !== original.body.startsAt;
    const changed =
      current.body.startsAt !== body.startsAt ||
      current.body.endsAt !== body.endsAt ||
      JSON.stringify(body.recurrence) !== JSON.stringify(current.body.recurrence);
    let series = original;
    let focus = stamp;
    this.resources.bookForMeeting((draft) => {
      if (single) {
        const previous = original.exceptions.get(stamp);
        original.exceptions.set(stamp, {
          patch: { ...previous?.patch, ...patch, recurrence: original.body.recurrence },
          replies: changed ? new Map() : previous?.replies,
        });
        releaseSlots(original, draft, actor, (key) => key === stamp);
        reserveSlots(original, draft, actor, occurrenceAt(original, stamp));
        return;
      }
      releaseSlots(original, draft, actor, (key) => !split || key >= stamp);
      if (split) {
        series = {
          ...structuredClone(original),
          id: crypto.randomUUID(),
          bookings: new Map(),
          exceptions: new Map([...original.exceptions].filter(([key]) => key >= stamp)),
          body,
        };
        truncate(original, stamp);
      } else {
        const delta = Date.parse(body.startsAt) - Date.parse(current.body.startsAt);
        const start = Date.parse(original.body.startsAt) + delta;
        series.body = {
          ...original.body,
          ...patch,
          startsAt: new Date(start).toISOString(),
          endsAt: new Date(
            start + Date.parse(body.endsAt) - Date.parse(body.startsAt),
          ).toISOString(),
        };
      }
      if (changed) {
        series.exceptions.clear();
        series.replies.clear();
        focus = body.startsAt;
      }
      reserveSlots(series, draft, actor);
    });
    this.series.set(id, original);
    this.series.set(series.id, series);
    if (!series.body.recurrence) focus = series.body.startsAt;
    return this.present(actor, occurrenceAt(series, focus));
  }
}

function truncate(series: MeetingSeries, stamp: string) {
  if (!series.body.recurrence) return;
  series.body.recurrence = {
    ...series.body.recurrence,
    until: new Date(Date.parse(stamp) - 1).toISOString(),
  };
  for (const key of series.exceptions.keys()) if (key >= stamp) series.exceptions.delete(key);
}
