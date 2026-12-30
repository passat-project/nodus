import {
  ui,
  type ChartHeatmap,
  type ChartPoint,
  type ChartTone,
  type WidgetValueFormat,
} from '@nodus/contracts';
import type { ECBasicOption } from 'echarts/types/dist/shared';

import {
  buildDurationYAxis,
  dashboardNumberFormatter,
  formatDashboardValue,
  resolveTargetForFormat,
} from './dashboard-value-format.js';
import type { EChartsThemePalette } from './echarts-canvas.js';

/** Экранирует HTML-спецсимволы в тултипе ECharts. */
export function escapeChartHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/** Возвращает индекс цвета `0..5` для слота `chart-1..6`. */
export function chartToneIndex(tone: ChartTone): number {
  const num = Number(tone.replace('chart-', ''));
  return Number.isFinite(num) && num >= 1 && num <= 6 ? num - 1 : 0;
}

export interface AdvancedChartContext {
  readonly primaryColor: string;
  readonly cursor: string;
  readonly palette: EChartsThemePalette;
  readonly baseTooltip: Record<string, unknown>;
  readonly axisLabelStyle: Record<string, unknown>;
  readonly points: readonly ChartPoint[];
  readonly heatmap?: ChartHeatmap;
  readonly unit: string;
  readonly valueFormat?: WidgetValueFormat;
  readonly activeKey: string | null;
  readonly targetValue?: number;
}

/** Строит опции ECharts для продвинутых типов: `gauge`, `funnel`, `heatmap`, `treemap`, `scatter`. */
export function buildAdvancedChartOption(
  chartType: 'gauge' | 'funnel' | 'heatmap' | 'treemap' | 'scatter',
  ctx: AdvancedChartContext,
): ECBasicOption {
  const {
    primaryColor,
    cursor,
    palette,
    baseTooltip,
    axisLabelStyle,
    points,
    unit,
    valueFormat,
    activeKey,
  } = ctx;
  const formatVal = (raw: number) => formatDashboardValue(raw, valueFormat, unit);

  if (chartType === 'gauge') {
    const first = points[0];
    const currentVal = first?.value ?? 0;
    const effectiveTarget = resolveTargetForFormat(ctx.targetValue, valueFormat);
    const defaultMinMax = valueFormat === 'duration_minutes' ? 60 : 100;
    const maxVal =
      effectiveTarget && effectiveTarget > 0
        ? effectiveTarget
        : Math.max(defaultMinMax, currentVal);
    return {
      animationDuration: 320,
      tooltip: {
        ...baseTooltip,
        formatter: () =>
          `<div style="font-weight:600">${escapeChartHtml(first?.label ?? ui.reports.labels.chartMetric)}</div><div>${escapeChartHtml(formatVal(currentVal))}</div>`,
      },
      series: [
        {
          type: 'gauge',
          min: 0,
          max: maxVal,
          startAngle: 205,
          endAngle: -25,
          radius: '92%',
          center: ['50%', '62%'],
          progress: { show: true, width: 12, roundCap: true, itemStyle: { color: primaryColor } },
          axisLine: { roundCap: true, lineStyle: { width: 12, color: [[1, palette.border]] } },
          pointer: { show: false },
          axisTick: { show: false },
          splitLine: { show: false },
          axisLabel: { show: false },
          title: {
            offsetCenter: [0, '26%'],
            fontSize: 12,
            color: palette.mutedForeground,
            fontFamily: palette.fontFamily,
          },
          detail: {
            valueAnimation: true,
            offsetCenter: [0, '-4%'],
            fontSize: valueFormat === 'duration_minutes' ? 20 : 24,
            fontWeight: 600,
            color: palette.foreground,
            fontFamily: palette.fontFamily,
            formatter: (v: number) => formatVal(v),
          },
          data: [{ value: currentVal, name: first?.label ?? '' }],
        },
      ],
    };
  }

  if (chartType === 'funnel') {
    return {
      animationDuration: 280,
      tooltip: {
        ...baseTooltip,
        trigger: 'item',
        formatter: (params: { name?: string; value?: number }) =>
          `<div style="font-weight:600">${escapeChartHtml(String(params.name ?? ''))}</div><div>${escapeChartHtml(formatVal(Number(params.value ?? 0)))}</div>`,
      },
      series: [
        {
          type: 'funnel',
          left: '10%',
          right: '10%',
          top: 8,
          bottom: 10,
          minSize: '18%',
          maxSize: '100%',
          sort: 'descending',
          gap: 3,
          cursor,
          label: {
            show: true,
            position: 'inside',
            color: '#ffffff',
            fontFamily: palette.fontFamily,
            fontSize: 11,
            formatter: (p: { name?: string; value?: number }) =>
              `${p.name}: ${formatVal(Number(p.value ?? 0))}`,
          },
          itemStyle: { borderColor: palette.card, borderWidth: 1, borderRadius: 4 },
          data: points.map((p, idx) => ({
            name: p.label,
            value: p.value,
            itemStyle: {
              color: palette.charts[idx % palette.charts.length] ?? primaryColor,
              opacity: activeKey !== null && p.key !== activeKey ? 0.28 : 1,
            },
          })),
        },
      ],
    };
  }

  if (chartType === 'heatmap') {
    const hm = ctx.heatmap;
    const xLabels = hm?.xLabels ?? points.map((p) => p.label);
    const yLabels = hm?.yLabels ?? [ui.reports.labels.chartValue];
    const cells = hm?.cells ?? points.map((p, idx): [number, number, number] => [idx, 0, p.value]);
    const maxVal = Math.max(1, ...cells.map((c) => c[2]));
    return {
      animationDuration: 260,
      tooltip: {
        ...baseTooltip,
        position: 'top',
        formatter: (params: { value?: [number, number, number] }) => {
          const [xi = 0, yi = 0, val = 0] = params.value ?? [];
          return `<div style="font-weight:600">${escapeChartHtml(yLabels[yi] ?? '')} · ${escapeChartHtml(xLabels[xi] ?? '')}</div><div>${escapeChartHtml(formatVal(val))}</div>`;
        },
      },
      grid: {
        top: 8,
        right: 12,
        bottom: 28,
        left: 8,
        outerBoundsMode: 'same',
        outerBoundsContain: 'axisLabel',
      },
      xAxis: {
        type: 'category',
        data: xLabels,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: axisLabelStyle,
      },
      yAxis: {
        type: 'category',
        data: yLabels,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: axisLabelStyle,
      },
      visualMap: {
        min: 0,
        max: maxVal,
        show: false,
        inRange: { color: [palette.muted, primaryColor] },
      },
      series: [
        {
          type: 'heatmap',
          data: cells,
          label: {
            show: cells.length <= 42,
            fontSize: 11,
            color: palette.foreground,
            formatter: (params: { value?: [number, number, number] }) =>
              formatVal(Number(params.value?.[2] ?? 0)),
          },
          itemStyle: { borderColor: palette.card, borderWidth: 2, borderRadius: 4 },
        },
      ],
    };
  }

  if (chartType === 'treemap') {
    return {
      animationDuration: 280,
      tooltip: {
        ...baseTooltip,
        formatter: (params: { name?: string; value?: number }) =>
          `<div style="font-weight:600">${escapeChartHtml(String(params.name ?? ''))}</div><div>${escapeChartHtml(formatVal(Number(params.value ?? 0)))}</div>`,
      },
      series: [
        {
          type: 'treemap',
          roam: false,
          nodeClick: false,
          breadcrumb: { show: false },
          left: 2,
          right: 2,
          top: 2,
          bottom: 2,
          itemStyle: { borderColor: palette.card, borderWidth: 2, borderRadius: 6 },
          label: {
            show: true,
            fontFamily: palette.fontFamily,
            fontSize: 12,
            color: '#ffffff',
          },
          data: points.map((p, idx) => ({
            name: p.label,
            pointKey: p.key,
            value: Math.max(0.01, p.value),
            itemStyle: {
              color: palette.charts[idx % palette.charts.length] ?? primaryColor,
              opacity: activeKey !== null && p.key !== activeKey ? 0.3 : 1,
            },
          })),
        },
      ],
    };
  }

  // `scatter` (точечная / пузырьковая диаграмма).
  const maxScatterY = Math.max(0, ...points.map((p) => p.value));
  const scatterYAxis =
    valueFormat === 'duration_minutes'
      ? buildDurationYAxis(maxScatterY, axisLabelStyle, palette.border)
      : {
          type: 'value' as const,
          splitLine: { lineStyle: { color: palette.border, type: 'dashed' as const } },
          axisLabel: axisLabelStyle,
        };
  return {
    animationDuration: 260,
    tooltip: {
      ...baseTooltip,
      trigger: 'item',
      formatter: (params: { name?: string; value?: number[] }) => {
        const vals = params.value ?? [];
        const x = dashboardNumberFormatter.format(Number(vals[0] ?? 0));
        const y = escapeChartHtml(formatVal(Number(vals[1] ?? 0)));
        return `<div style="font-weight:600">${escapeChartHtml(String(params.name ?? ''))}</div><div>X: ${x}, Y: ${y}</div>`;
      },
    },
    grid: {
      top: 12,
      right: 16,
      bottom: 24,
      left: 10,
      outerBoundsMode: 'same',
      outerBoundsContain: 'axisLabel',
    },
    xAxis: {
      type: 'value',
      splitLine: { lineStyle: { color: palette.border, type: 'dashed' } },
      axisLabel: axisLabelStyle,
    },
    yAxis: scatterYAxis,
    series: [
      {
        type: 'scatter',
        cursor,
        symbolSize: (val: number[]) => Math.max(10, Math.min(34, (val[2] ?? 12) * 1.1)),
        data: points.map((p, idx) => ({
          name: p.label,
          value: [idx + 1, p.value, p.sizeValue ?? Math.max(10, Math.min(24, p.value / 2))],
          itemStyle: {
            color: palette.charts[idx % palette.charts.length] ?? primaryColor,
            opacity: activeKey !== null && p.key !== activeKey ? 0.28 : 0.85,
          },
        })),
      },
    ],
  };
}
