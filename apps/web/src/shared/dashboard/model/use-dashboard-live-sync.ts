import { useCallback, useContext, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { type QueryClient, QueryClientContext } from '@tanstack/react-query';
import type {
  DashboardCrossFilters,
  DashboardCustomRange,
  DashboardPeriod,
  DashboardScopeContext,
  DashboardWidget,
  RunningTimer,
} from '@nodus/contracts';

import { tasksKeys } from '../../api/tasks-keys.js';
import type { ActiveCrossFilter } from './cross-filter.js';

/** Порог устаревания снимка полотна при смене периода или фильтров (чуть выше серверного TTL 10 с, #2065). */
export const DASHBOARD_SNAPSHOT_STALE_MS = 15_000;

/** Порог устаревания виджетов живых трудозатрат при возврате на вкладку или окно (#2065). */
export const LIVE_LABOR_FOCUS_STALE_MS = 30_000;

/** Единый синхронный интервал обновления виджетов живых трудозатрат на видимой вкладке (#2065). */
export const LIVE_LABOR_POLL_MS = 60_000;

/** Порог свежести для минутного пульса (не дублирует только что обновлённые по WS/focus/фильтру виджеты, #2065). */
export const LIVE_LABOR_POLL_STALE_MS = 45_000;

/** Дебаунс одновременных событий `visibilitychange` и `focus` при возврате в окно браузера. */
const FOCUS_DEDUP_MS = 1_000;

/** Готовые BI-метрики, включающие живые открытые таймеры на сервере (зеркалит `TIME_ENTRY_METRICS`, #1974). */
export const LIVE_LABOR_METRICS: ReadonlySet<string> = new Set([
  'labor_hours_total',
  'labor_hours_trend',
  'labor_by_user',
  'overtime_by_user',
  'projects_top_hours',
  'department_load_vs_norm',
  'labor_plan_vs_fact',
]);

/** Проверяет, зависит ли виджет от живого времени идущих таймеров (`time_entries` / `tasks.spentHours`, #2065). */
export function isLiveLaborWidget(widget: DashboardWidget): boolean {
  const bq =
    widget.kind === 'pivot' || widget.kind === 'table'
      ? widget.builderQuery
      : 'builderQuery' in widget && widget.dataMode === 'builder'
        ? widget.builderQuery
        : undefined;

  if (bq) {
    if (bq.entity === 'time_entries') return true;
    if (bq.entity !== 'tasks') return false;
    if (bq.groupBy?.field === 'spentHours' || bq.seriesBy?.field === 'spentHours') return true;
    if (bq.measures.some((m) => m.field === 'spentHours')) return true;
    if (bq.columns?.includes('spentHours')) return true;
    if (bq.where.some((c) => 'field' in c && String(c.field) === 'spentHours')) return true;
    return false;
  }

  return 'metric' in widget && LIVE_LABOR_METRICS.has(widget.metric);
}

/** Строит стабильную подпись параметров среза полотна (период + глобальные и кросс-фильтры). */
export function buildDashboardSnapshotSignature(params: {
  globalPeriod: DashboardPeriod;
  customRange?: DashboardCustomRange;
  globalFilterValues: DashboardCrossFilters;
  crossFilters: readonly ActiveCrossFilter[];
}): string {
  const sortedGlobal = Object.entries(params.globalFilterValues)
    .filter(([, value]) => value !== undefined && value !== '')
    .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify({
    period: params.globalPeriod,
    customRange: params.globalPeriod === 'custom' ? (params.customRange ?? null) : null,
    globalFilters: sortedGlobal,
    crossFilters: params.crossFilters.map((f) => [f.dimension, f.value, f.sourceWidgetId]),
  });
}

const TIMER_QUERY_KEY = tasksKeys.timer();

/** Сверяет ключ кэша TanStack Query с ключом собственного таймера (`tasksKeys.timer()`). */
function isOwnTimerQueryKey(queryKey: readonly unknown[]): boolean {
  return (
    queryKey.length === TIMER_QUERY_KEY.length &&
    TIMER_QUERY_KEY.every((part, idx) => queryKey[idx] === part)
  );
}

/**
 * Реактивно читает признак идущего собственного таймера из кэша TanStack Query
 * без лишних HTTP-запросов и предупреждений об отсутствующем `queryFn` (#2065).
 */
function useOwnTimerRunning(queryClient: QueryClient | undefined): boolean {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!queryClient) return () => undefined;
      return queryClient.getQueryCache().subscribe((event) => {
        if (Array.isArray(event.query.queryKey) && isOwnTimerQueryKey(event.query.queryKey)) {
          onStoreChange();
        }
      });
    },
    [queryClient],
  );

  const getSnapshot = useCallback((): boolean => {
    if (!queryClient) return false;
    const timer = queryClient.getQueryData<RunningTimer | null>(TIMER_QUERY_KEY);
    return timer?.state === 'running';
  }, [queryClient]);

  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}

export interface UseDashboardLiveSyncParams {
  /** Ключ текущего полотна (`resetKey`): смена сбрасывает сравнение без лишнего refetch. */
  readonly resetKey: string;
  /** Префикс ключей TanStack Query полотна (`home` или `report:<id>`). */
  readonly queryPrefix: string;
  /** Рамка данных полотна (`personal` отслеживает только собственный таймер; прочие — также таймеры коллег). */
  readonly scopeContext?: DashboardScopeContext;
  /** Активные виджеты текущего полотна. */
  readonly widgets: readonly DashboardWidget[];
  /** Выключено в режиме редактирования полотна. */
  readonly isEditing: boolean;
  /** Приостановка запросов, пока грузится контекст превью шаблона. */
  readonly queriesEnabled?: boolean;
  /** Текущий глобальный период шапки. */
  readonly globalPeriod: DashboardPeriod;
  /** Произвольный диапазон дат при `period === 'custom'`. */
  readonly customRange?: DashboardCustomRange;
  /** Глобальные фильтры шапки. */
  readonly globalFilterValues: DashboardCrossFilters;
  /** Активные кросс-фильтры полотна. */
  readonly crossFilters: readonly ActiveCrossFilter[];
}

/**
 * Поддерживает единый согласованный срез и свежесть живых трудозатрат на BI-полотне (#2065):
 * 1. При смене периода/фильтров подтягивает устаревшие (≥ 15 с) активные виджеты полотна,
 *    включая виджеты с закреплённым периодом («Сегодня»), чтобы весь экран жил в одном моменте.
 * 2. Для полотен с живыми трудозатратами обновляет их синхронно при возврате на вкладку (≥ 30 с)
 *    и единым пульсом раз в 60 с на видимой вкладке (в личном отчёте — только пока тикает свой таймер).
 */
export function useDashboardLiveSync({
  resetKey,
  queryPrefix,
  scopeContext,
  widgets,
  isEditing,
  queriesEnabled = true,
  globalPeriod,
  customRange,
  globalFilterValues,
  crossFilters,
}: UseDashboardLiveSyncParams): void {
  const queryClient = useContext(QueryClientContext);
  const active = Boolean(queryClient) && queriesEnabled && !isEditing;

  const hasLiveLaborWidgets = useMemo(
    () => widgets.some((widget) => isLiveLaborWidget(widget)),
    [widgets],
  );

  // Реактивно читаем состояние собственного таймера из кэша шапки без лишнего HTTP-запроса.
  const ownTimerRunning = useOwnTimerRunning(queryClient);

  const isPersonalScope = scopeContext?.kind === 'personal';
  const trackLiveLabor = active && hasLiveLaborWidgets && (!isPersonalScope || ownTimerRunning);

  const snapshotSignature = useMemo(
    () =>
      buildDashboardSnapshotSignature({
        globalPeriod,
        customRange,
        globalFilterValues,
        crossFilters,
      }),
    [crossFilters, customRange, globalFilterValues, globalPeriod],
  );

  const refetchLiveLabor = useCallback(
    (minAgeMs: number) => {
      if (!queryClient) return;
      const now = Date.now();
      void queryClient.refetchQueries({
        queryKey: ['dashboard-widget', queryPrefix],
        type: 'active',
        predicate: (query) => {
          if (query.meta?.isLiveLabor !== true) return false;
          if (query.state.fetchStatus === 'fetching') return false;
          if (minAgeMs <= 0) return true;
          return query.state.dataUpdatedAt > 0 && now - query.state.dataUpdatedAt >= minAgeMs;
        },
      });
    },
    [queryClient, queryPrefix],
  );

  // 1. Согласованный срез полотна при смене периода/фильтров (подтягивает устаревшие закреплённые виджеты).
  const prevSliceRef = useRef({ resetKey, snapshotSignature });
  useEffect(() => {
    const prev = prevSliceRef.current;
    prevSliceRef.current = { resetKey, snapshotSignature };
    if (!active || !queryClient) return;
    if (prev.resetKey !== resetKey) return;
    if (prev.snapshotSignature === snapshotSignature) return;

    const now = Date.now();
    void queryClient.refetchQueries({
      queryKey: ['dashboard-widget', queryPrefix],
      type: 'active',
      predicate: (query) =>
        query.state.fetchStatus !== 'fetching' &&
        query.state.dataUpdatedAt > 0 &&
        now - query.state.dataUpdatedAt >= DASHBOARD_SNAPSHOT_STALE_MS,
    });
  }, [active, queryClient, queryPrefix, resetKey, snapshotSignature]);

  // 2. Обновление живых трудозатрат при возврате на вкладку / окно + единый 60-секундный пульс полотна.
  const lastFocusRefreshAtRef = useRef(0);
  useEffect(() => {
    if (!trackLiveLabor || typeof window === 'undefined' || typeof document === 'undefined') return;

    const handleResume = () => {
      if (document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (now - lastFocusRefreshAtRef.current < FOCUS_DEDUP_MS) return;
      lastFocusRefreshAtRef.current = now;
      refetchLiveLabor(LIVE_LABOR_FOCUS_STALE_MS);
    };

    // При активации эффекта (возврат из `<Activity mode="hidden">` в apps/desktop
    // или выход из режима редактирования спустя ≥ 30 с) сразу подтягиваем устаревшие
    // трудозатраты; на свежем маунте (dataUpdatedAt === 0 / < 30 с) это no-op (#2065).
    if (document.visibilityState === 'visible') {
      refetchLiveLabor(LIVE_LABOR_FOCUS_STALE_MS);
    }

    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('focus', handleResume);
    const intervalId = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      refetchLiveLabor(LIVE_LABOR_POLL_STALE_MS);
    }, LIVE_LABOR_POLL_MS);

    return () => {
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('focus', handleResume);
      window.clearInterval(intervalId);
    };
  }, [refetchLiveLabor, trackLiveLabor]);
}
