import {
  infiniteQueryOptions,
  keepPreviousData,
  queryOptions,
  useInfiniteQuery,
  useQuery,
} from '@tanstack/react-query';
import type {
  CalendarBirthdays,
  CalendarDeadlines,
  CalendarWindow,
  ListMeetingsQuery,
  ListMeetingsResponse,
  MeetingAvailability,
  MeetingAvailabilityBody,
  MeetingDetail,
} from '@nodus/contracts';

import { api } from '../../../shared/api-client.js';
import { calendarKeys } from '../../../shared/calendar/calendar-keys.js';
import { useDebouncedValue } from '../../../shared/lib/use-debounced-value.js';

function queryString(params: Record<string, unknown>) {
  const result = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    result.set(
      key,
      typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value),
    );
  }
  return result.toString();
}

export function meetingOptions(filter: ListMeetingsQuery) {
  return infiniteQueryOptions({
    queryKey: calendarKeys.events(filter),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      api<ListMeetingsResponse>(
        `/calendar/events?${queryString({ ...filter, cursor: pageParam })}`,
        { signal },
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    staleTime: 15_000,
    gcTime: 5 * 60_000,
  });
}

export function useMeetings(filter: ListMeetingsQuery) {
  return useInfiniteQuery({
    ...meetingOptions(filter),
    // Чужую занятость не подставляем даже на время запроса другой персоны.
    placeholderData: (previous, query) =>
      query?.queryKey[2].colleagueId === filter.colleagueId
        ? keepPreviousData(previous)
        : undefined,
  });
}

export function useMeeting(id: string, occurrenceStart: string | undefined, open: boolean) {
  return useQuery({
    queryKey: calendarKeys.meeting(id, occurrenceStart),
    queryFn: ({ signal }) =>
      api<MeetingDetail>(
        `/calendar/events/${id}${occurrenceStart ? `?${queryString({ occurrenceStart })}` : ''}`,
        { signal },
      ),
    enabled: open && !!id && !id.startsWith('temp-'),
    retry: false,
    staleTime: 10_000,
  });
}

export function deadlineOptions(range: CalendarWindow) {
  return queryOptions({
    queryKey: calendarKeys.deadlines(range),
    queryFn: ({ signal }) =>
      api<CalendarDeadlines>(`/calendar/layers/task-deadlines?${queryString(range)}`, { signal }),
    staleTime: 30_000,
    gcTime: 5 * 60_000,
  });
}

export function birthdayOptions(range: CalendarWindow) {
  return queryOptions({
    queryKey: calendarKeys.birthdays(range),
    queryFn: ({ signal }) =>
      api<CalendarBirthdays>(`/calendar/layers/birthdays?${queryString(range)}`, { signal }),
    staleTime: 60_000,
    gcTime: 5 * 60_000,
  });
}

export function useMeetingLayers(range: CalendarWindow, deadlines: boolean, birthdays: boolean) {
  const tasks = useQuery({
    ...deadlineOptions(range),
    enabled: deadlines,
    placeholderData: keepPreviousData,
  });
  const people = useQuery({
    ...birthdayOptions(range),
    enabled: birthdays,
    placeholderData: keepPreviousData,
  });
  return {
    waiting:
      (deadlines && (tasks.isPending || tasks.isPlaceholderData)) ||
      (birthdays && (people.isPending || people.isPlaceholderData)),
    deadlines: deadlines ? tasks.data?.items : undefined,
    birthdays: birthdays ? people.data?.items : undefined,
    error: (deadlines && tasks.isError) || (birthdays && people.isError),
    retry: () => {
      if (deadlines && tasks.isError) void tasks.refetch();
      if (birthdays && people.isError) void people.refetch();
    },
  };
}

export function useMeetingAvailability(body: MeetingAvailabilityBody | null) {
  const fingerprint = body ? JSON.stringify(body) : null;
  const ready = useDebouncedValue(fingerprint, 150, { immediateWhenEmpty: true }) === fingerprint;
  const result = useQuery({
    queryKey: calendarKeys.availability(body),
    queryFn: ({ signal }) =>
      api<MeetingAvailability>('/calendar/availability', { method: 'POST', body, signal }),
    enabled: !!body && ready,
    gcTime: 0,
    retry: false,
    placeholderData: keepPreviousData,
  });
  // Пока идёт пересчёт, шкала держит прежние интервалы и не мигает, а подсказки окон
  // и вывод о конфликте ждут ответа именно на текущий запрос.
  const failed = !!body && ready && result.isError;
  return {
    data: body && !failed ? result.data : undefined,
    stale: !ready || result.isPlaceholderData || !result.data,
    failed,
    refetch: result.refetch,
  };
}
