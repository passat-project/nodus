import type { InfiniteData, QueryClient, QueryKey } from '@tanstack/react-query';
import {
  matchesWithLayout,
  type CancelMeetingBody,
  type CreateMeetingBody,
  type ListMeetingsQuery,
  type ListMeetingsResponse,
  type Meeting,
  type MeetingDetail,
  type MeetingItem,
  type MeetingSummary,
  type RespondMeetingBody,
  type UpdateMeetingBody,
} from '@nodus/contracts';

import { calendarKeys } from '../../../shared/calendar/calendar-keys.js';

export type MeetingCommand =
  | { kind: 'create'; body: CreateMeetingBody }
  | { kind: 'update'; id: string; body: UpdateMeetingBody; original: MeetingSummary }
  | { kind: 'cancel'; id: string; body: CancelMeetingBody }
  | { kind: 'rsvp'; id: string; body: RespondMeetingBody };
type Pages = InfiniteData<ListMeetingsResponse>;
type Existing = Exclude<MeetingCommand, { kind: 'create' }>;

/** Проверяет, подходит ли встреча под параметры кэша списка (включая поиск с поддержкой смены раскладки). */
function matches(item: MeetingSummary, query: ListMeetingsQuery) {
  return (
    item.startsAt < query.to &&
    item.endsAt > query.from &&
    (item.isCompanyEvent ? query.includeCompany !== false : query.includeMine !== false) &&
    (!query.search || matchesWithLayout(item.title, query.search))
  );
}

function pending(id: string, body: CreateMeetingBody): MeetingSummary {
  return {
    id,
    opaqueBusy: false,
    startsAt: body.startsAt,
    endsAt: body.endsAt,
    occurrenceStart: body.startsAt,
    title: body.title,
    repeating: !!body.recurrence,
    allDay: body.allDay,
    isOrganizer: true,
    isCompanyEvent: body.isCompanyEvent,
    visibility: body.visibility,
    rsvpStatus: 'accepted',
    locationLabel: null,
    canEdit: false,
  };
}

function inScope(item: MeetingSummary, { id, body }: Existing) {
  return (
    item.id === id &&
    (body.scope === 'all' ||
      item.occurrenceStart === body.occurrenceStart ||
      (body.scope === 'following' && item.occurrenceStart >= body.occurrenceStart))
  );
}

function patch<T extends MeetingSummary>(item: T, command: Existing, userId: string): T {
  if (command.kind === 'cancel') return { ...item, cancelledAt: new Date().toISOString() };
  if (command.kind === 'rsvp') {
    const { status, comment } = command.body;
    const detail = item as MeetingSummary & Partial<Meeting>;
    const attendees = detail.attendees?.map((a) =>
      a.user.id === userId ? { ...a, status, comment: comment ?? null } : a,
    );
    return { ...item, rsvpStatus: status, ...(attendees ? { attendees } : {}) };
  }
  const { body, original } = command;
  const next = {
    ...item,
    title: body.title ?? item.title,
    allDay: body.allDay ?? item.allDay,
    isCompanyEvent: body.isCompanyEvent ?? item.isCompanyEvent,
    visibility: body.visibility ?? item.visibility,
  };
  if (body.startsAt && body.endsAt) {
    const start =
      Date.parse(item.startsAt) + Date.parse(body.startsAt) - Date.parse(original.startsAt);
    next.startsAt = new Date(start).toISOString();
    next.endsAt = new Date(
      start + Date.parse(body.endsAt) - Date.parse(body.startsAt),
    ).toISOString();
  }
  return next;
}

/** Откат восстанавливает только свою встречу: соседние ответы и новые строки не затираются. */
export async function optimisticallyApply(
  qc: QueryClient,
  command: MeetingCommand,
  userId: string,
) {
  const id = command.kind === 'create' ? `temp-${crypto.randomUUID()}` : command.id;
  const root = calendarKeys.eventsRoot();
  await Promise.all([
    qc.cancelQueries({ queryKey: root }),
    qc.cancelQueries({ queryKey: calendarKeys.meetingRoot(id) }),
  ]);
  const lists: [QueryKey, Pages][] = [];
  const details: [QueryKey, MeetingDetail][] = [];
  for (const [key, data] of qc.getQueriesData<Pages>({ queryKey: root })) {
    if (!data) continue;
    const query = key[2] as ListMeetingsQuery;
    const temp = command.kind === 'create' ? pending(id, command.body) : null;
    if (temp && !matches(temp, query)) continue;
    lists.push([key, data]);
    qc.setQueryData<Pages>(key, {
      ...data,
      pages: data.pages.map((page, index) => {
        if (temp) return index ? page : { ...page, items: [temp, ...page.items] };
        const items = page.items.flatMap((item): MeetingItem[] => {
          if (item.opaqueBusy || command.kind === 'create' || !inScope(item, command))
            return [item];
          if (command.kind === 'cancel') return [];
          const next = patch(item, command, userId);
          return matches(next, query) ? [next] : [];
        });
        return { ...page, items };
      }),
    });
  }
  if (command.kind !== 'create') {
    for (const [key, data] of qc.getQueriesData<MeetingDetail>({
      queryKey: calendarKeys.meetingRoot(id),
    })) {
      if (!data || data.opaqueBusy || !inScope(data, command)) continue;
      details.push([key, data]);
      qc.setQueryData(key, patch(data, command, userId));
    }
  }
  return { id, lists, details };
}

export function rollbackMeeting(
  qc: QueryClient,
  snapshot: Awaited<ReturnType<typeof optimisticallyApply>>,
) {
  for (const [key, old] of snapshot.lists) {
    qc.setQueryData<Pages>(
      key,
      (current) =>
        current && {
          ...current,
          pages: current.pages.map((page, i) => {
            const items = page.items.filter((m) => m.id !== snapshot.id);
            old.pages[i]?.items.forEach((m, position) => {
              if (m.id === snapshot.id) items.splice(position, 0, m);
            });
            return { ...page, items };
          }),
        },
    );
  }
  for (const [key, data] of snapshot.details) qc.setQueryData(key, data);
}

export function reconcileMeeting(qc: QueryClient, tempId: string, meeting: Meeting) {
  if (tempId.startsWith('temp-')) {
    qc.setQueriesData<Pages>(
      { queryKey: calendarKeys.eventsRoot() },
      (current) =>
        current && {
          ...current,
          pages: current.pages.map((page) => ({
            ...page,
            items: page.items.map((item) => (item.id === tempId ? meeting : item)),
          })),
        },
    );
  }
  qc.setQueryData(calendarKeys.meeting(meeting.id, meeting.occurrenceStart), meeting);
}
