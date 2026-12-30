import { useContext, useMemo } from 'react';
import {
  QueryClient,
  QueryClientContext,
  keepPreviousData,
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import {
  WORK_CALENDAR_YEAR_MAX,
  WORK_CALENDAR_YEAR_MIN,
  indexWorkCalendar,
  type PutWorkCalendarYearBody,
  type WorkCalendarDay,
  type WorkCalendarMap,
  type WorkCalendarResponse,
} from '@nodus/contracts';

import { api } from '../api-client.js';
import { calendarAvailableForModules } from '../api/calendar-available.js';
import { useAuthStore } from '../auth-store.js';
import { calendarKeys } from './calendar-keys.js';

/** Запасной клиент для изолированных unit-тестов без `QueryClientProvider` (`enabled: false`). */
const FALLBACK_QUERY_CLIENT = new QueryClient();

/** Опции запроса производственного календаря за календарный год (`GET /calendar/work-calendar?year=`). */
export function workCalendarYearOptions(year: number) {
  return queryOptions({
    queryKey: calendarKeys.workCalendarYear(year),
    queryFn: async (): Promise<WorkCalendarDay[]> => {
      const res = await api<WorkCalendarResponse>(`/calendar/work-calendar?year=${year}`);
      return res.days;
    },
    staleTime: 10 * 60_000,
    gcTime: 30 * 60_000,
    retry: false,
  });
}

/** Опции запроса производственного календаря за диапазон дат (`from..to`, может пересекать границу года). */
export function workCalendarRangeOptions(from: string, to: string) {
  return queryOptions({
    queryKey: calendarKeys.workCalendarRange(from, to),
    queryFn: async (): Promise<WorkCalendarDay[]> => {
      const qs = new URLSearchParams({ from, to }).toString();
      const res = await api<WorkCalendarResponse>(`/calendar/work-calendar?${qs}`);
      return res.days;
    },
    staleTime: 10 * 60_000,
    gcTime: 30 * 60_000,
    retry: false,
  });
}

/** Читает исключения производственного календаря за год (безопасно работает без `QueryClientProvider`, вне диапазона `2020..2100` и при выключенном флаге `calendar`). */
export function useWorkCalendarYear(year: number, options?: { enabled?: boolean }) {
  const client = useContext(QueryClientContext);
  const modules = useAuthStore((s) => s.user?.modules);
  const available = calendarAvailableForModules(modules);
  const inRange =
    Number.isInteger(year) && year >= WORK_CALENDAR_YEAR_MIN && year <= WORK_CALENDAR_YEAR_MAX;
  const query = useQuery(
    {
      ...workCalendarYearOptions(year),
      enabled: Boolean(client) && available && inRange && (options?.enabled ?? true),
      placeholderData: inRange ? keepPreviousData : undefined,
    },
    client ?? FALLBACK_QUERY_CLIENT,
  );
  const map: WorkCalendarMap = useMemo(() => indexWorkCalendar(query.data), [query.data]);
  return { ...query, days: query.data ?? [], map };
}

/** Читает исключения производственного календаря за произвольный диапазон дат `from..to` (`YYYY-MM-DD`). */
export function useWorkCalendarRange(
  from: string | null | undefined,
  to: string | null | undefined,
  options?: { enabled?: boolean },
) {
  const client = useContext(QueryClientContext);
  const modules = useAuthStore((s) => s.user?.modules);
  const available = calendarAvailableForModules(modules);
  const ready = Boolean(client && available && from && to && (options?.enabled ?? true));
  const query = useQuery(
    {
      ...workCalendarRangeOptions(from ?? '1970-01-01', to ?? '1970-01-01'),
      enabled: ready,
      placeholderData: keepPreviousData,
    },
    client ?? FALLBACK_QUERY_CLIENT,
  );
  const map: WorkCalendarMap = useMemo(() => indexWorkCalendar(query.data), [query.data]);
  return { ...query, days: query.data ?? [], map };
}

/** Сохраняет производственный календарь за выбранный год (`PUT /calendar/work-calendar/:year`) с идемпотентностью и немедленным обновлением кэша. */
export function useSaveWorkCalendarYear() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ year, body }: { year: number; body: PutWorkCalendarYearBody }) =>
      api<WorkCalendarResponse>(`/calendar/work-calendar/${year}`, {
        method: 'PUT',
        body,
      }),
    onSuccess: (res, vars) => {
      const savedKey = calendarKeys.workCalendarYear(vars.year);
      queryClient.setQueryData(savedKey, res.days);
      // Инвалидируем остальные годы и range-запросы (из-за `recurring`), не рефетча только что сохранённый год.
      void queryClient.invalidateQueries({
        queryKey: calendarKeys.workCalendarRoot(),
        predicate: (q) => JSON.stringify(q.queryKey) !== JSON.stringify(savedKey),
      });
    },
  });
}
