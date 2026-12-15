// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Permission } from '@nodus/contracts';

import { api } from '../../../shared/api-client.js';
import { calendarKeys } from '../../../shared/calendar/calendar-keys.js';
import { currentAuthUser } from '../../../shared/mocks/data/users.js';
import { filterWorkspaceStorageKey } from '../../../shared/views/list-filters-storage.js';
import { MEETING_LIST } from '../lib/meeting-filters.js';
import { DEFAULT_LAYERS, meetingDates } from '../lib/meeting-calendar.js';
import {
  prefetchCalendarEntry,
  resourceWindow,
  warmBookingNeighbors,
  warmMeetingNeighbors,
} from './calendar-prefetch.js';
import { useMeetings } from './meeting-queries.js';
import { useResourceWindow } from './use-resource-window.js';
import { useWarmCalendarWindows } from './use-calendar-window.js';

vi.mock('../../../shared/api-client.js', () => ({ api: vi.fn() }));
const user = { ...currentAuthUser, modules: ['calendar', 'tasks'] };
const month = {
  scale: 'month' as const,
  anchor: '2032-03-08',
  typeId: null,
  preset: 'all' as const,
};
const query = (anchor: string) => ({
  view: 'month' as const,
  ...meetingDates('month', anchor).range,
  includeMine: true,
  includeCompany: true,
});
let client: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.mocked(api).mockResolvedValue({ items: [], nextCursor: null });
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  localStorage.clear();
});

it('прогрев недели включает первый месяц и подготавливает соседей без второго запроса при открытии', async () => {
  await prefetchCalendarEntry(client, user, { date: month.anchor });
  expect(client.getQueryData(calendarKeys.events(query(month.anchor)))).toBeDefined();
  await warmMeetingNeighbors(client, month.anchor, 'month', DEFAULT_LAYERS);
  expect(client.getQueryData(calendarKeys.events(query('2032-02-01')))).toBeDefined();
  expect(client.getQueryData(calendarKeys.events(query('2032-04-01')))).toBeDefined();
  vi.mocked(api).mockClear();
  const { result, rerender } = renderHook((anchor) => useMeetings(query(anchor)), {
    initialProps: month.anchor,
    wrapper,
  });
  expect(result.current.isSuccess).toBe(true);
  rerender('2032-04-01');
  expect(result.current.isPlaceholderData).toBe(false);
  expect(result.current.isSuccess).toBe(true);
  expect(api).not.toHaveBeenCalled();
});

it('кэш слоёв соблюдает права и флаги сотрудника', async () => {
  localStorage.setItem(
    filterWorkspaceStorageKey(user.id, MEETING_LIST),
    JSON.stringify({
      views: [],
      effectivePin: { kind: 'builtin', builtinId: 'all' },
      effectiveVisibleFields: null,
      companyDefaultsMeta: { defaultsEpoch: 1, fieldsEpoch: 1 },
      canManageCompanyDefaults: false,
    }),
  );
  const search = { view: 'month', date: month.anchor };
  const { range } = meetingDates('month', month.anchor);
  await prefetchCalendarEntry(client, { ...user, modules: ['calendar'], permissions: [] }, search);
  expect(client.getQueryData(calendarKeys.deadlines(range))).toBeUndefined();
  expect(client.getQueryData(calendarKeys.birthdays(range))).toBeUndefined();
  await prefetchCalendarEntry(
    client,
    { ...user, permissions: [Permission.DIRECTORY_READ] },
    search,
  );
  expect(client.getQueryData(calendarKeys.deadlines(range))).toBeDefined();
  expect(client.getQueryData(calendarKeys.birthdays(range))).toBeDefined();
});

it('бронь, масштаб и даты меняются единым кадром на холодной странице; ошибка не стирает прошлый месяц', async () => {
  await prefetchCalendarEntry(client, user, { tab: 'resources', date: month.anchor });
  const filter = resourceWindow(month);
  expect(client.getQueryData(calendarKeys.bookings(filter))).toEqual([]);
  client.setQueryData(calendarKeys.bookings(filter), [{ id: 'march' }]);
  const { result, rerender } = renderHook((view) => useResourceWindow(view, user.id), {
    initialProps: month,
    wrapper,
  });
  expect(result.current.bookings[0]?.id).toBe('march');
  vi.mocked(api).mockRejectedValueOnce(new Error('offline'));
  rerender({ ...month, anchor: '2032-04-01' });
  expect(result.current.holding).toBe(true);
  expect(result.current.timeline.from).toBe('2032-03-01');
  await waitFor(() => expect(result.current.failed).toBe(true));
  expect(result.current.bookings[0]?.id).toBe('march');
  expect(result.current.shift(1)).toBe('2032-05-01');
  vi.mocked(api).mockResolvedValueOnce({ items: [{ id: 'april' }] });
  result.current.retry();
  await waitFor(() => expect(result.current.timeline.from).toBe('2032-04-01'));
  expect(result.current.bookings[0]?.id).toBe('april');
});

it('прогрев Ганта не теряет тип, пресет и пользователя и переходит с декабря на январь', async () => {
  const target = { ...month, anchor: '2032-12-18', typeId: 'car', preset: 'my_trips' as const };
  await warmBookingNeighbors(client, target, user.id);
  const january = resourceWindow({ ...target, anchor: '2033-01-01' }, user.id);
  expect(january).toEqual({
    from: '2032-12-31T21:00:00.000Z',
    to: '2033-01-31T21:00:00.000Z',
    typeId: 'car',
    ownerUserId: user.id,
  });
  expect(client.getQueryData(calendarKeys.bookings(january))).toBeDefined();
  expect(
    client.getQueryData(calendarKeys.bookings({ ...january, ownerUserId: 'other' })),
  ).toBeUndefined();
});

it('при серии быстрых переходов прогревает соседей только последнего окна', async () => {
  const warm = vi.fn(async (key: string) => key);
  const { rerender } = renderHook((key: string) => useWarmCalendarWindows(key, () => warm(key)), {
    initialProps: 'a',
    wrapper,
  });
  rerender('b');
  rerender('c');
  await waitFor(() => expect(warm).toHaveBeenCalledWith('c'));
  expect(warm).toHaveBeenCalledTimes(1);
});
