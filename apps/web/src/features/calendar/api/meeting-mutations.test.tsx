// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, type InfiniteData } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ListMeetingsResponse, Meeting, MeetingItem } from '@nodus/contracts';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { api } from '../../../shared/api-client.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { calendarKeys } from '../../../shared/calendar/calendar-keys.js';
import { currentAuthUser, userIds, userRef } from '../../../shared/mocks/data/users.js';
import { meetingDates, slotAt } from '../lib/meeting-calendar.js';
import { meetingDraft } from '../lib/meeting-draft.js';
import { MeetingsMockStore } from './mocks/meetings-mock-store.js';
import { ResourcesMockStore } from './mocks/resources-mock-store.js';
import { useMeetingMutation } from './meeting-mutations.js';

vi.mock('../../../shared/api-client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../shared/api-client.js')>()),
  api: vi.fn(),
}));
const owner = { ...userRef(userIds.polomar), canManageAll: false, canManageWorkflow: false };
const day = '2031-07-03';
const body = {
  ...meetingDraft(slotAt(day, 600)),
  title: 'Совет',
  attendeeIds: [currentAuthUser.id],
};
const event = new MeetingsMockStore(new ResourcesMockStore()).create(owner, body);
const id = event.id;
const stamp = event.occurrenceStart;
const detail = calendarKeys.meeting(id, stamp);
const query = { view: 'week' as const, ...meetingDates('week', day).range };
const list = calendarKeys.events(query);
const filtered = calendarKeys.events({ ...query, search: 'Скрытая' });
const pages = (...items: MeetingItem[]): InfiniteData<ListMeetingsResponse> => ({
  pages: [{ items, nextCursor: null }],
  pageParams: [undefined],
});
let qc: QueryClient;
const items = (key = list) =>
  qc.getQueryData<InfiniteData<ListMeetingsResponse>>(key)?.pages[0]?.items;
const mount = () =>
  renderHook(() => useMeetingMutation(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    ),
  }).result;

function deferredMeeting() {
  let resolve!: (value: Meeting) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Meeting>((success, failure) => {
    resolve = success;
    reject = failure;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  qc = new QueryClient();
  useAuthStore.setState({ user: currentAuthUser });
  qc.setQueryData(list, pages(event));
  qc.setQueryData(filtered, pages());
  qc.setQueryData(detail, event);
});
afterEach(() => {
  cleanup();
  qc.clear();
  vi.clearAllMocks();
  useAuthStore.setState({ user: null });
});

it('до ответа RSVP меняет карточку, сетку и очередь «Приглашения», откат восстанавливает без потери соседей', async () => {
  const otherInvite = { eventId: crypto.randomUUID(), occurrenceStart: stamp, title: 'Другая' };
  const myInvite = { eventId: id, occurrenceStart: stamp, title: event.title };
  qc.setQueryData(calendarKeys.invitationsRoot(), { items: [myInvite, otherInvite] });

  const pending = deferredMeeting();
  vi.mocked(api).mockReturnValueOnce(pending.promise);
  const result = mount();
  act(() =>
    result.current.mutate({
      kind: 'rsvp',
      id,
      body: { occurrenceStart: stamp, scope: 'this', status: 'accepted' },
    }),
  );
  await waitFor(() => expect(qc.getQueryData<Meeting>(detail)?.rsvpStatus).toBe('accepted'));
  expect(items()).toMatchObject([{ rsvpStatus: 'accepted' }]);
  // Строка оптимистично убрана из кэша «Приглашения» до ответа сервера.
  expect(
    qc.getQueryData<{ items: Array<{ eventId: string }> }>(calendarKeys.invitationsRoot())?.items,
  ).toEqual([otherInvite]);
  const neighbor = { ...event, id: crypto.randomUUID() };
  qc.setQueryData(list, pages(...items()!, neighbor));
  pending.reject(new Error('Нет связи'));
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(items()).toEqual([event, neighbor]);
  expect(qc.getQueryData(detail)).toEqual(event);
  expect(
    qc.getQueryData<{ items: Array<{ eventId: string }> }>(calendarKeys.invitationsRoot())?.items,
  ).toEqual([myInvite, otherInvite]);
});

it('создание не засоряет выдачу другого фильтра и заменяет временную запись серверной', async () => {
  const pending = deferredMeeting();
  vi.mocked(api).mockReturnValueOnce(pending.promise);
  const result = mount();
  act(() => result.current.mutate({ kind: 'create', body }));
  await waitFor(() => expect(items()?.[0]?.id).toMatch(/^temp-/));
  expect(items(filtered)).toEqual([]);
  const saved = { ...event, id: crypto.randomUUID() };
  pending.resolve(saved);
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(items()?.map((item) => item.id)).toEqual([saved.id, id]);
  expect(qc.getQueryData(calendarKeys.meeting(saved.id, stamp))).toEqual(saved);
});

it('перенос за пределы текущего окна убирает запись только из этой недели', async () => {
  const pending = deferredMeeting();
  vi.mocked(api).mockReturnValueOnce(pending.promise);
  const target = slotAt('2031-07-17', 630);
  const result = mount();
  act(() =>
    result.current.mutate({
      kind: 'update',
      id,
      original: event,
      body: { occurrenceStart: stamp, scope: 'this', ...target },
    }),
  );
  await waitFor(() => expect(items()).toEqual([]));
  expect(qc.getQueryData(detail)).toMatchObject(target);
  pending.resolve({ ...event, ...target });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
});

it('отмена конкретного дня не удаляет остальные вхождения', async () => {
  const second = {
    ...event,
    ...slotAt('2031-07-04', 600),
    occurrenceStart: slotAt('2031-07-04', 600).startsAt,
  };
  qc.setQueryData(list, pages(event, second));
  const result = mount();
  vi.mocked(api).mockResolvedValueOnce({ ok: true });
  act(() =>
    result.current.mutate({ kind: 'cancel', id, body: { scope: 'this', occurrenceStart: stamp } }),
  );
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(items()).toEqual([second]);
});
