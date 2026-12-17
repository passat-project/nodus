import { ui, type ChartPoint, type ChartSeries, type ChartTone } from '@nodus/contracts';
import type { ECBasicOption } from 'echarts/types/dist/shared';

import { chartToneIndex } from './chart-options-advanced.js';
import type { EChartsThemePalette } from './echarts-canvas.js';

export interface ExtendedChartContext {
  readonly primaryColor: string;
  readonly cursor: string;
  readonly palette: EChartsThemePalette;
  readonly baseTooltip: Record<string, unknown>;
  readonly axisLabelStyle: Record<string, unknown>;
  readonly crispState: { duration: number; easing: 'cubicOut' };
  readonly legendConfig: (visible: boolean) => Record<string, unknown>;
  readonly points: readonly ChartPoint[];
  readonly showLegend?: boolean;
  readonly showValues?: boolean;
  readonly activeKey: string | null;
}

/** Строит конфигурацию ECharts для кольцевых (`donut`) и круговых (`pie`) диаграмм. */
export function buildDonutPieChartOption(
  chartType: 'donut' | 'pie',
  ctx: ExtendedChartContext & {
    formatItemTooltip: (params: { name?: string; value?: number; percent?: number }) => string;
  },
): ECBasicOption {
  const {
    primaryColor,
    cursor,
    palette,
    baseTooltip,
    crispState,
    legendConfig,
    points,
    showLegend,
    showValues,
    activeKey,
    formatItemTooltip,
  } = ctx;
  const legendVisible = showLegend ?? true;

  return {
    animationDuration: 260,
    animationEasing: 'cubicOut',
    stateAnimation: crispState,
    tooltip: { ...baseTooltip, trigger: 'item', formatter: formatItemTooltip },
    legend: legendConfig(legendVisible),
    series: [
      {
        type: 'pie',
        radius: chartType === 'donut' ? ['52%', '78%'] : ['0%', '78%'],
        center: ['50%', legendVisible ? '43%' : '50%'],
        padAngle: chartType === 'donut' ? 2 : 1,
        avoidLabelOverlap: true,
        cursor,
        selectedMode: false,
        itemStyle: { borderRadius: 6, borderColor: palette.card, borderWidth: 2 },
        label: showValues
          ? {
              show: true,
              fontSize: 11,
              color: palette.foreground,
              formatter: (p: { percent?: number }) => `${Math.round(p.percent ?? 0)}%`,
            }
          : { show: false },
        emphasis: {
          focus: 'none',
          scale: true,
          scaleSize: 4,
          itemStyle: { shadowBlur: 10, shadowColor: 'rgba(0,0,0,0.14)' },
        },
        data: points.map((point, idx) => {
          const color = palette.charts[idx % palette.charts.length] ?? primaryColor;
          const isDimmed = activeKey !== null && point.key !== activeKey;
          const isSelected = activeKey !== null && point.key === activeKey;
          return {
            name: point.label,
            value: point.value,
            itemStyle: {
              color,
              opacity: isDimmed ? 0.25 : 1,
              borderWidth: isSelected ? 3 : 2,
            },
          };
        }),
      },
    ],
  };
}

/** Строит конфигурацию ECharts для многосерийных и комбинированных графиков (`grouped_bar`, `stacked_bar`, `stacked_100_bar`, `combo`). */
export function buildMultiSeriesChartOption(
  chartType: 'grouped_bar' | 'stacked_bar' | 'stacked_100_bar' | 'combo',
  ctx: ExtendedChartContext & {
    tone: ChartTone;
    categories?: readonly string[];
    series?: readonly ChartSeries[];
  },
): ECBasicOption {
  const {
    primaryColor,
    cursor,
    palette,
    baseTooltip,
    axisLabelStyle,
    crispState,
    legendConfig,
    points,
    tone,
    categories,
    series,
    showLegend,
    showValues,
  } = ctx;

  const xCats = categories && categories.length > 0 ? categories : points.map((p) => p.label);
  const effectiveSeries: readonly ChartSeries[] =
    series && series.length > 0
      ? series
      : [
          {
            key: 'primary',
            label: ui.reports.labels.chartActual,
            values: points.map((p) => p.value),
            tone,
            renderAs: 'bar',
          },
          ...(points.some((p) => p.secondaryValue !== undefined)
            ? [
                {
                  key: 'secondary',
                  label: ui.reports.labels.chartPlan,
                  values: points.map((p) => p.secondaryValue ?? 0),
                  tone: 'chart-2' as ChartTone,
                  renderAs: chartType === 'combo' ? ('line' as const) : ('bar' as const),
                },
              ]
            : []),
        ];

  const isStacked = chartType === 'stacked_bar' || chartType === 'stacked_100_bar';
  const isPct = chartType === 'stacked_100_bar';
  const colTotals = isPct
    ? xCats.map((_, idx) =>
        Math.max(
          0.0001,
          effectiveSeries.reduce((sum, s) => sum + Math.max(0, s.values[idx] ?? 0), 0),
        ),
      )
    : [];
  const legendVisible = showLegend ?? effectiveSeries.length > 1;

  return {
    animationDuration: 260,
    stateAnimation: crispState,
    tooltip: {
      ...baseTooltip,
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
    },
    legend: legendConfig(legendVisible),
    // outerBoundsContain (#1538): подписи осей внутри границ сетки при малой
    // ширине (канон ECharts 6).
    grid: {
      top: 12,
      right: 12,
      bottom: legendVisible ? 34 : 22,
      left: 8,
      outerBoundsMode: 'same',
      outerBoundsContain: 'axisLabel',
    },
    xAxis: {
      type: 'category',
      data: xCats,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { ...axisLabelStyle, interval: 0, overflow: 'truncate', width: 84 },
    },
    yAxis: {
      type: 'value',
      max: isPct ? 100 : undefined,
      splitLine: { lineStyle: { color: palette.border, type: 'dashed' } },
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: isPct ? { ...axisLabelStyle, formatter: '{value}%' } : axisLabelStyle,
    },
    series: effectiveSeries.map((s, idx) => {
      const color = s.tone
        ? (palette.charts[chartToneIndex(s.tone)] ?? primaryColor)
        : (palette.charts[idx % palette.charts.length] ?? primaryColor);
      const isLine =
        chartType === 'combo' &&
        (s.renderAs === 'line' ||
          (idx === effectiveSeries.length - 1 && effectiveSeries.length > 1));
      const vals = isPct
        ? s.values.map((v, i) => Math.round((Math.max(0, v) / (colTotals[i] ?? 1)) * 1000) / 10)
        : s.values;
      return isLine
        ? {
            name: s.label,
            type: 'line',
            smooth: 0.25,
            symbol: 'circle',
            symbolSize: 7,
            lineStyle: { color, width: 2.5 },
            itemStyle: { color, borderColor: palette.card, borderWidth: 1.5 },
            data: vals,
          }
        : {
            name: s.label,
            type: 'bar',
            stack: isStacked ? 'total' : undefined,
            barMaxWidth: isStacked ? 36 : 24,
            cursor,
            itemStyle: {
              color,
              borderRadius: isStacked ? [0, 0, 0, 0] : [5, 5, 0, 0],
            },
            label: showValues
              ? { show: true, position: 'top', fontSize: 10, color: palette.mutedForeground }
              : undefined,
            data: vals,
          };
    }),
  };
}
