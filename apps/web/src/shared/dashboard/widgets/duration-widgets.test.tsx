// @vitest-environment jsdom
import { useEffect } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { DashboardWidget } from '@nodus/contracts';

import { buildChartOption } from './chart-options.js';
import { ChartWidget } from './chart-widget.js';
import type { EChartsThemePalette } from './echarts-canvas.js';
import { HorizontalBarChart } from './horizontal-bar-chart.js';
import { KpiWidget } from './kpi-widget.js';
import { LeaderboardWidget } from './leaderboard-widget.js';
import { PivotWidget } from './pivot-widget.js';
import { TableWidget, formatTableCellValue } from './table-widget.js';

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
}));

vi.mock('../model/dashboard-runtime.js', () => ({
  useDashboardRuntime: () => ({}),
}));

const echartsMountCount = { value: 0 };
const echartsOptionsSpy = vi.fn();
vi.mock('./echarts-canvas.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./echarts-canvas.js')>();
  return {
    ...actual,
    useEChartsThemePalette: () => PALETTE,
    EChartsCanvas: ({ option }: { option: Record<string, unknown> }) => {
      useEffect(() => {
        echartsMountCount.value += 1;
      }, []);
      echartsOptionsSpy(option);
      return <div data-testid="mock-echarts" />;
    },
  };
});

const PALETTE: EChartsThemePalette = {
  foreground: '#111',
  mutedForeground: '#666',
  border: '#ddd',
  card: '#fff',
  popover: '#fff',
  popoverForeground: '#111',
  muted: '#eee',
  charts: ['#4B57C8', '#2F7A1E', '#D97706', '#0284C7', '#9333EA', '#E11D48'],
  fontFamily: 'Onest',
};

describe('BI-виджеты с duration_minutes (#2070)', () => {
  it('KpiWidget отображает «2 ч 18 м», переводит цель/светофор из часов и не показывает дробных часов', () => {
    const widget: Extract<DashboardWidget, { kind: 'kpi' }> = {
      id: 'k1',
      kind: 'kpi',
      title: 'Сегодня',
      layout: { x: 0, y: 0, w: 3, h: 3 },
      source: 'tasks',
      metric: 'labor_hours_total',
      period: 'today',
      tone: 'chart-1',
      icon: 'clock',
      targetValue: 8,
      thresholds: { good: 6, warn: 2, direction: 'higher_better' },
    };
    const { container } = render(
      <KpiWidget
        widget={widget}
        data={{
          kind: 'kpi',
          value: 138,
          valueFormat: 'duration_minutes',
          previousValue: 120,
          deltaPercent: 15,
        }}
        isEditing={false}
      />,
    );
    expect(container.textContent).toContain('2 ч 18 м');
    expect(container.textContent).toContain('Цель: 8 ч');
    expect(container.textContent).toContain('29%');
    expect(container.textContent).not.toContain('2,3');
  });

  it('LeaderboardWidget, HorizontalBarChart, PivotWidget и TableWidget выводят точные часы и минуты', () => {
    const leaderWidget: Extract<DashboardWidget, { kind: 'leaderboard' }> = {
      id: 'l1',
      kind: 'leaderboard',
      title: 'Трудозатраты по задачам',
      layout: { x: 0, y: 0, w: 6, h: 6 },
      source: 'tasks',
      metric: 'labor_by_user',
      period: 'this_week',
      limit: 10,
      tone: 'chart-1',
    };
    render(
      <>
        <LeaderboardWidget
          widget={leaderWidget}
          data={{
            kind: 'leaderboard',
            valueFormat: 'duration_minutes',
            rows: [
              { id: 't1', label: 'Чертежи', value: 372, valueFormat: 'duration_minutes' },
              { id: 't2', label: 'Вопросы', value: 45, valueFormat: 'duration_minutes' },
            ],
          }}
          isEditing={false}
        />
        <HorizontalBarChart
          points={[{ key: 'p1', label: 'Проект А', value: 126 }]}
          tone="chart-1"
          unit=""
          valueFormat="duration_minutes"
          canCrossFilter={false}
          activeKey={null}
        />
        <PivotWidget
          widget={{
            id: 'p1',
            kind: 'pivot',
            title: 'Сводная',
            layout: { x: 0, y: 0, w: 6, h: 6 },
            builderQuery: {
              entity: 'time_entries',
              measures: [{ fn: 'sum', field: 'minutes' }],
              where: [],
              sortBy: 'value_desc',
              limit: 10,
            },
            period: 'this_week',
            tone: 'chart-1',
            showTotals: true,
            heatmapCells: false,
          }}
          data={{
            kind: 'pivot',
            valueFormat: 'duration_minutes',
            rowLabels: ['Отдел'],
            colLabels: ['Неделя 1'],
            cells: [[150]],
            rowTotals: [150],
            colTotals: [150],
            grandTotal: 150,
          }}
          isEditing={false}
        />
        <TableWidget
          data={{
            kind: 'table',
            total: 1,
            columns: [
              { key: 'taskId', label: 'Задача' },
              { key: 'minutes', label: 'Время', format: 'duration_minutes' },
            ],
            rows: [{ id: 't1', entityKind: 'task', cells: { taskId: 'Анализ', minutes: 95 } }],
          }}
          isEditing={false}
        />
      </>,
    );

    expect(screen.getByText('6 ч 12 м')).toBeTruthy();
    expect(screen.getByText('45 м')).toBeTruthy();
    expect(screen.getByText('2 ч 6 м')).toBeTruthy();
    expect(screen.getAllByText('2 ч 30 м').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('1 ч 35 м')).toBeTruthy();
    expect(formatTableCellValue(138, 'duration_minutes')).toBe('2 ч 18 м');
  });

  it('buildChartOption форматирует оси, тултипы, подписи и цель всех графиков для duration_minutes', () => {
    const barOpt = buildChartOption({
      chartType: 'bar',
      tone: 'chart-1',
      showValues: true,
      targetValue: 4,
      points: [{ key: 'd1', label: '29.12.2026', value: 138 }],
      unit: '',
      valueFormat: 'duration_minutes',
      canCrossFilter: false,
      activeKey: null,
      palette: PALETTE,
    }) as Record<string, unknown>;
    const barYAxis = barOpt.yAxis as {
      interval: number;
      axisLabel: { formatter: (v: number) => string };
    };
    expect(barYAxis.interval).toBe(60);
    expect(barYAxis.axisLabel.formatter(120)).toBe('2 ч');
    const barSeries = (
      barOpt.series as Array<{
        markLine: { label: { formatter: string }; data: Array<{ yAxis: number }> };
        label: { formatter: (p: { value: number }) => string };
      }>
    )[0]!;
    expect(barSeries.markLine.data[0]?.yAxis).toBe(240);
    expect(barSeries.markLine.label.formatter).toContain('4 ч');
    expect(barSeries.label.formatter({ value: 138 })).toBe('2 ч 18 м');

    const groupedOpt = buildChartOption({
      chartType: 'grouped_bar',
      tone: 'chart-1',
      showValues: true,
      points: [{ key: 'u1', label: 'Иванов', value: 138 }],
      categories: ['Иванов'],
      series: [
        { key: 'plan', label: 'План', values: [120], valueFormat: 'duration_minutes' },
        { key: 'fact', label: 'Факт', values: [138], valueFormat: 'duration_minutes' },
      ],
      unit: '',
      valueFormat: 'duration_minutes',
      canCrossFilter: false,
      activeKey: null,
      palette: PALETTE,
    }) as { tooltip: { formatter: (p: unknown) => string } };
    const html = groupedOpt.tooltip.formatter([
      { axisValueLabel: 'Иванов', seriesName: 'План', seriesIndex: 0, dataIndex: 0, value: 120 },
      { axisValueLabel: 'Иванов', seriesName: 'Факт', seriesIndex: 1, dataIndex: 0, value: 138 },
    ]);
    expect(html).toContain('2 ч');
    expect(html).toContain('2 ч 18 м');

    const gaugeOpt = buildChartOption({
      chartType: 'gauge',
      tone: 'chart-1',
      targetValue: 8,
      points: [{ key: 'g', label: 'День', value: 138 }],
      unit: '',
      valueFormat: 'duration_minutes',
      canCrossFilter: false,
      activeKey: null,
      palette: PALETTE,
    }) as { series: Array<{ max: number; detail: { formatter: (v: number) => string } }> };
    expect(gaugeOpt.series[0]?.max).toBe(480);
    expect(gaugeOpt.series[0]?.detail.formatter(138)).toBe('2 ч 18 м');

    const funnelOpt = buildChartOption({
      chartType: 'funnel',
      tone: 'chart-1',
      points: [{ key: 's1', label: 'Этап', value: 95 }],
      unit: '',
      valueFormat: 'duration_minutes',
      canCrossFilter: false,
      activeKey: null,
      palette: PALETTE,
    }) as {
      series: Array<{ label: { formatter: (p: { name: string; value: number }) => string } }>;
    };
    expect(funnelOpt.series[0]?.label.formatter({ name: 'Этап', value: 95 })).toBe(
      'Этап: 1 ч 35 м',
    );
  });

  it('ChartWidget перемонтирует ECharts при смене valueFormat и форматирует 1-ю меру на односерийных графиках (#2070)', () => {
    echartsMountCount.value = 0;
    echartsOptionsSpy.mockClear();
    const widget: Extract<DashboardWidget, { kind: 'chart' }> = {
      id: 'c1',
      kind: 'chart',
      title: 'Списания',
      layout: { x: 0, y: 0, w: 6, h: 6 },
      source: 'tasks',
      metric: 'labor_hours_trend',
      chartType: 'bar',
      period: 'this_week',
      tone: 'chart-1',
    };
    const { rerender } = render(
      <ChartWidget
        widget={widget}
        data={{
          kind: 'chart',
          points: [{ key: 'a', label: 'А', value: 138 }],
          categories: ['А'],
          series: [
            { key: 'm_0', label: 'Время', values: [138], valueFormat: 'duration_minutes' },
            { key: 'm_1', label: 'Кол-во', values: [3] },
          ],
        }}
      />,
    );
    expect(echartsMountCount.value).toBe(1);
    const firstOpt = echartsOptionsSpy.mock.calls[0]?.[0] as {
      yAxis: { axisLabel: { formatter?: (v: number) => string } };
    };
    expect(firstOpt.yAxis.axisLabel.formatter?.(120)).toBe('2 ч');

    // Смена метрики на обычную числовую без смены chartType/showLegend обязана перемонтировать EChartsCanvas (сброс yAxis).
    rerender(
      <ChartWidget
        widget={{ ...widget, metric: 'tasks_by_status' }}
        data={{
          kind: 'chart',
          points: [{ key: 'active', label: 'В работе', value: 5 }],
        }}
      />,
    );
    expect(echartsMountCount.value).toBe(2);
    const secondOpt = echartsOptionsSpy.mock.calls.at(-1)?.[0] as {
      yAxis: { interval?: number; axisLabel: { formatter?: unknown } };
    };
    expect(secondOpt.yAxis.interval).toBeUndefined();
    expect(secondOpt.yAxis.axisLabel.formatter).toBeUndefined();
  });
});
