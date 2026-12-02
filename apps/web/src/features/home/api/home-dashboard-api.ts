import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  DashboardCrossFilters,
  DashboardPeriod,
  DashboardResponse,
  DashboardSourcesResponse,
  DashboardWidget,
  SaveDashboardBody,
  WidgetQueryBody,
  WidgetQueryResult,
} from '@nodus/contracts';

import { api } from '../../../shared/api-client.js';
import { homeKeys } from '../../../shared/api/home-keys.js';

/** Собирает декларативный запрос виджета (null — статический виджет без серверного запроса). */
export function buildWidgetQuery(
  widget: DashboardWidget,
  globalPeriod: DashboardPeriod,
  filters?: DashboardCrossFilters,
): WidgetQueryBody | null {
  const activeFilters =
    filters && Object.values(filters).some((v) => v !== undefined) ? filters : undefined;
  switch (widget.kind) {
    case 'kpi':
      return {
        kind: 'kpi',
        source: widget.source,
        metric: widget.metric,
        period: widget.period === 'inherit' ? globalPeriod : widget.period,
        ...(activeFilters ? { filters: activeFilters } : {}),
      };
    case 'chart':
      return {
        kind: 'chart',
        source: widget.source,
        metric: widget.metric,
        period: widget.period === 'inherit' ? globalPeriod : widget.period,
        ...(activeFilters ? { filters: activeFilters } : {}),
      };
    case 'leaderboard':
      return {
        kind: 'leaderboard',
        source: widget.source,
        metric: widget.metric,
        period: widget.period === 'inherit' ? globalPeriod : widget.period,
        limit: widget.limit,
        ...(activeFilters ? { filters: activeFilters } : {}),
      };
    case 'news_feed':
      return {
        kind: 'news_feed',
        channelId: widget.channelId,
        limit: widget.limit,
      };
    case 'absences_today':
      return {
        kind: 'absences_today',
        showUpcoming: widget.showUpcoming,
        limit: widget.limit,
      };
    case 'birthdays':
      return {
        kind: 'birthdays',
        daysAhead: widget.daysAhead,
        limit: widget.limit,
      };
    case 'banner':
      return null;
  }
}

/** Канонический ключ запроса для дедупликации одинаковых BI-виджетов. */
export function canonicalWidgetQueryKey(query: WidgetQueryBody): string {
  const entries = Object.entries(query).sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(entries);
}

/** Загрузка текущего документа корпоративной Главной. */
export function useHomeDashboard() {
  return useQuery({
    queryKey: homeKeys.dashboard(),
    queryFn: ({ signal }) => api<DashboardResponse>('/home/dashboard', { signal }),
    staleTime: 60_000,
  });
}

/** Каталог доступных BI-источников, метрик и открытых каналов новостей (для редактора). */
export function useHomeSources(enabled: boolean) {
  return useQuery({
    queryKey: homeKeys.sources(),
    queryFn: ({ signal }) => api<DashboardSourcesResponse>('/home/sources', { signal }),
    enabled,
    staleTime: 120_000,
  });
}

/**
 * Выполнение декларативного BI-запроса одного виджета:
 * - дедупликация по каноническому ключу;
 * - `keepPreviousData` при смене периода (без моргания спиннерами);
 * - отмена устаревших запросов через `AbortSignal`;
 * - изоляция ошибок на уровне одной карточки.
 */
export function useWidgetQuery(
  widget: DashboardWidget,
  globalPeriod: DashboardPeriod,
  filters?: DashboardCrossFilters,
) {
  const body = buildWidgetQuery(widget, globalPeriod, filters);
  const key = body ? canonicalWidgetQueryKey(body) : 'static';
  return useQuery({
    queryKey: homeKeys.widgetQuery(key),
    queryFn: ({ signal }) =>
      api<WidgetQueryResult>('/home/widgets/query', {
        method: 'POST',
        body,
        signal,
      }),
    enabled: body !== null,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });
}

/** Сохранение корпоративного дашборда Главной с проверкой ревизии (`409` при конфликте). */
export function useSaveHomeDashboard() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: SaveDashboardBody) =>
      api<DashboardResponse>('/home/dashboard', {
        method: 'PUT',
        body,
      }),
    onSuccess: (saved) => {
      qc.setQueryData(homeKeys.dashboard(), saved);
    },
  });
}

/** Сброс Главной к системному шаблону по умолчанию. */
export function useResetHomeDashboard() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api<DashboardResponse>('/home/dashboard/reset', {
        method: 'POST',
        body: {},
      }),
    onSuccess: (resetDoc) => {
      qc.setQueryData(homeKeys.dashboard(), resetDoc);
    },
  });
}
