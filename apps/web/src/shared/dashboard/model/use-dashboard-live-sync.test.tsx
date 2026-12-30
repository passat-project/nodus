// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  DashboardCrossFilters,
  DashboardPeriod,
  DashboardScopeContext,
  DashboardWidget,
  RunningTimer,
  WidgetQueryResult,
} from '@nodus/contracts';

import { tasksKeys } from '../../api/tasks-keys.js';
import type { ActiveCrossFilter } from './cross-filter.js';
import {
  DashboardRuntimeProvider,
  useDashboardWidgetQuery,
  type DashboardRuntimeContextValue,
} from './dashboard-runtime.js';
import {
  DASHBOARD_SNAPSHOT_STALE_MS,
  LIVE_LABOR_FOCUS_STALE_MS,
  LIVE_LABOR_POLL_MS,
  LIVE_LABOR_POLL_STALE_MS,
  useDashboardLiveSync,
} from './use-dashboard-live-sync.js';

const L = { x: 0, y: 0, w: 3, h: 3 };
const KPI_TODAY: DashboardWidget = {
  id: 'my-kpi-today',
  kind: 'kpi',
  title: 'Сегодня',
  layout: L,
  source: 'tasks',
  metric: 'labor_hours_total',
  period: 'today',
  tone: 'chart-1',
  icon: 'clock',
};
const KPI_PERIOD: DashboardWidget = {
  id: 'my-kpi-period',
  kind: 'kpi',
  title: 'За период',
  layout: L,
  source: 'tasks',
  metric: 'labor_hours_total',
  period: 'inherit',
  tone: 'chart-2',
  icon: 'chart',
  showSparkline: true,
};
const KPI_ACTIVE: DashboardWidget = {
  id: 'my-kpi-active',
  kind: 'kpi',
  title: 'В работе',
  layout: L,
  source: 'tasks',
  metric: 'tasks_active',
  period: 'all',
  tone: 'chart-3',
  icon: 'tasks',
};
const RUNNING_TIMER: RunningTimer = {
  entryId: 'te-1',
  startedAt: '2026-12-30T17:00:00.000Z',
  state: 'running',
  pausedAt: null,
  accumulatedSeconds: 1800,
  elapsedSeconds: 1800,
  task: { id: 'task-1', number: 1, title: 'Задача' },
};
const PAUSED_TIMER: RunningTimer = {
  ...RUNNING_TIMER,
  state: 'paused',
  pausedAt: '2026-12-30T17:30:00.000Z',
};

const makeOkKpi = (value: number): WidgetQueryResult => ({
  status: 'ok',
  generatedAt: new Date().toISOString(),
  data: { kind: 'kpi', value, unit: 'ч', previousValue: 4.1, deltaPercent: 50 },
});
const setVisibility = (value: DocumentVisibilityState) => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value });
};
const flushQueries = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));

function WidgetBox({
  widget,
  globalPeriod,
  filters,
}: {
  widget: DashboardWidget;
  globalPeriod: DashboardPeriod;
  filters?: DashboardCrossFilters;
}) {
  const { query } = useDashboardWidgetQuery(widget, globalPeriod, filters);
  return (
    <div data-testid={widget.id}>
      {query.data?.data?.kind === 'kpi' ? query.data.data.value : ''}
    </div>
  );
}

interface HarnessProps {
  resetKey?: string;
  queryPrefix?: string;
  scopeContext?: DashboardScopeContext;
  widgets: readonly DashboardWidget[];
  isEditing?: boolean;
  globalPeriod: DashboardPeriod;
  globalFilterValues?: DashboardCrossFilters;
  crossFilters?: readonly ActiveCrossFilter[];
  queryWidget: DashboardRuntimeContextValue['queryWidget'];
}

function SyncHarness({
  resetKey = 'report-1',
  queryPrefix = 'report:report-1',
  scopeContext = { kind: 'personal' },
  widgets,
  isEditing = false,
  globalPeriod,
  globalFilterValues = {},
  crossFilters = [],
  queryWidget,
}: HarnessProps) {
  useDashboardLiveSync({
    resetKey,
    queryPrefix,
    scopeContext,
    widgets,
    isEditing,
    globalPeriod,
    globalFilterValues,
    crossFilters,
  });
  return (
    <DashboardRuntimeProvider
      value={{ queryPrefix, queryWidget, scopeContext, globalFilterValues }}
    >
      {widgets.map((w) => (
        <WidgetBox key={w.id} widget={w} globalPeriod={globalPeriod} filters={globalFilterValues} />
      ))}
    </DashboardRuntimeProvider>
  );
}

/** Тесты синхронного среза BI-полотна и живого обновления трудозатрат (#2065). */
describe('useDashboardLiveSync (#2065)', () => {
  let qc: QueryClient;
  const wrap = (props: HarnessProps) => (
    <QueryClientProvider client={qc}>
      <SyncHarness {...props} />
    </QueryClientProvider>
  );

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-30T18:00:00.000Z'));
    setVisibility('visible');
    qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  });

  afterEach(() => {
    qc.clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('дедуплицирует «Сегодня» и «За период: Сегодня» и подтягивает устаревший срез при смене периода', async () => {
    let calls = 0;
    const queryWidget = vi.fn().mockImplementation(async (body: { period?: string }) => {
      calls += 1;
      return makeOkKpi(body.period === 'today' ? (calls <= 2 ? 6.1 : 6.3) : 18.5);
    });
    const widgets = [KPI_TODAY, KPI_PERIOD];
    const { rerender, getByTestId } = render(
      wrap({ widgets, globalPeriod: 'this_week', queryWidget }),
    );
    await flushQueries();
    expect(queryWidget).toHaveBeenCalledTimes(2);
    expect(getByTestId('my-kpi-today').textContent).toBe('6.1');

    await act(async () => void (await vi.advanceTimersByTimeAsync(5_000)));
    rerender(wrap({ widgets, globalPeriod: 'today', queryWidget }));
    await flushQueries();
    expect(queryWidget).toHaveBeenCalledTimes(2);
    expect(getByTestId('my-kpi-today').textContent).toBe('6.1');
    expect(getByTestId('my-kpi-period').textContent).toBe('6.1');

    await act(
      async () => void (await vi.advanceTimersByTimeAsync(DASHBOARD_SNAPSHOT_STALE_MS + 5_000)),
    );
    rerender(wrap({ widgets, globalPeriod: 'this_month', queryWidget }));
    await flushQueries();
    expect(getByTestId('my-kpi-today').textContent).toBe('6.3');
  });

  it('в личном отчёте без идущего таймера (пауза) фоновый пульс и focus-обновление не срабатывают', async () => {
    qc.setQueryData(tasksKeys.timer(), PAUSED_TIMER);
    const queryWidget = vi.fn().mockResolvedValue(makeOkKpi(5.4));
    render(wrap({ widgets: [KPI_TODAY, KPI_ACTIVE], globalPeriod: 'this_week', queryWidget }));
    await flushQueries();
    expect(queryWidget).toHaveBeenCalledTimes(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIVE_LABOR_POLL_MS * 2);
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(queryWidget).toHaveBeenCalledTimes(2);
  });

  it('при идущем таймере обновляет только трудозатраты: пульс 60 с, порог свежести, focus и стоп', async () => {
    qc.setQueryData(tasksKeys.timer(), RUNNING_TIMER);
    const queryWidget = vi.fn().mockResolvedValue(makeOkKpi(6.3));
    const { unmount } = render(
      wrap({ widgets: [KPI_TODAY, KPI_ACTIVE], globalPeriod: 'this_week', queryWidget }),
    );
    await flushQueries();
    queryWidget.mockClear();

    await act(async () => void (await vi.advanceTimersByTimeAsync(LIVE_LABOR_POLL_MS)));
    expect(queryWidget).toHaveBeenCalledTimes(1);
    expect(queryWidget.mock.calls[0]?.[0]).toMatchObject({ metric: 'labor_hours_total' });
    queryWidget.mockClear();

    setVisibility('hidden');
    // Сдвигаем на некратное минуте время (t = 210_000), чтобы следующий тик setInterval пришёлся на t = 240_000.
    await act(
      async () => void (await vi.advanceTimersByTimeAsync(LIVE_LABOR_POLL_MS * 2 + 30_000)),
    );
    expect(queryWidget).not.toHaveBeenCalled();

    setVisibility('visible');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(queryWidget).toHaveBeenCalledTimes(1);
    queryWidget.mockClear();

    // Повторный focus (t = 230_000, возраст 20 с < 30 с) и минутный тик setInterval (t = 240_000, возраст 30 с < 45 с)
    // не дублируют свежий запрос; следующий тик (t = 300_000, возраст 90 с ≥ 45 с) срабатывает.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIVE_LABOR_FOCUS_STALE_MS - 10_000);
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(queryWidget).not.toHaveBeenCalled();
    expect(LIVE_LABOR_POLL_STALE_MS).toBeGreaterThan(30_000);

    await act(async () => void (await vi.advanceTimersByTimeAsync(LIVE_LABOR_POLL_MS)));
    expect(queryWidget).toHaveBeenCalledTimes(1);
    queryWidget.mockClear();

    await act(async () => {
      qc.setQueryData(tasksKeys.timer(), null);
      await vi.advanceTimersByTimeAsync(LIVE_LABOR_POLL_MS * 2);
    });
    expect(queryWidget).not.toHaveBeenCalled();
    unmount();
  });

  it('при возврате из редактирования/Activity спустя ≥ 30 с сразу освежает трудозатраты', async () => {
    qc.setQueryData(tasksKeys.timer(), RUNNING_TIMER);
    const queryWidget = vi.fn().mockResolvedValue(makeOkKpi(6.4));
    const base = {
      widgets: [KPI_TODAY, KPI_ACTIVE],
      globalPeriod: 'this_week' as const,
      queryWidget,
    };
    const { rerender } = render(wrap({ ...base, isEditing: false }));
    await flushQueries();
    queryWidget.mockClear();

    rerender(wrap({ ...base, isEditing: true }));
    await act(
      async () => void (await vi.advanceTimersByTimeAsync(LIVE_LABOR_FOCUS_STALE_MS + 10_000)),
    );
    expect(queryWidget).not.toHaveBeenCalled();

    rerender(wrap({ ...base, isEditing: false }));
    await flushQueries();
    expect(queryWidget).toHaveBeenCalledTimes(1);
    expect(queryWidget.mock.calls[0]?.[0]).toMatchObject({ metric: 'labor_hours_total' });
  });

  it('в корпоративном отчёте (не personal) обновляет трудозатраты без своего таймера и чистит ресурсы', async () => {
    qc.setQueryData(tasksKeys.timer(), null);
    const queryWidget = vi.fn().mockResolvedValue(makeOkKpi(42.0));
    const { unmount } = render(
      wrap({
        widgets: [KPI_TODAY, KPI_ACTIVE],
        scopeContext: { kind: 'company' },
        globalPeriod: 'this_week',
        queryWidget,
      }),
    );
    await flushQueries();
    queryWidget.mockClear();

    await act(async () => void (await vi.advanceTimersByTimeAsync(LIVE_LABOR_POLL_MS)));
    expect(queryWidget).toHaveBeenCalledTimes(1);

    unmount();
    queryWidget.mockClear();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIVE_LABOR_POLL_MS * 2);
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(queryWidget).not.toHaveBeenCalled();
  });
});
