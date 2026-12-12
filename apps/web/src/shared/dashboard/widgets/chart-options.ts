import type { ChartHeatmap, ChartPoint, ChartSeries, ChartTone, ChartType } from '@nodus/contracts';
import type { ECBasicOption } from 'echarts/types/dist/shared';

import {
  buildAdvancedChartOption,
  chartToneIndex,
  escapeChartHtml,
} from './chart-options-advanced.js';
import type { EChartsThemePalette } from './echarts-canvas.js';

const valueFormatter = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });

export interface BuildChartOptionParams {
  chartType: ChartType;
  tone: ChartTone;
  showLegend?: boolean;
  showValues?: boolean;
  targetValue?: number;
  points: readonly ChartPoint[];
  categories?: readonly string[];
  series?: readonly ChartSeries[];
  heatmap?: ChartHeatmap;
  unit: string;
  canCrossFilter: boolean;
  activeKey: string | null;
  palette: EChartsThemePalette;
}

/**
 * Строит конфигурацию `Apache ECharts 6.1` для всех 15 типов графиков (#1201, #1466):
 * базовые (`bar`, `line`, `area`, `donut`, `pie`), многосерийные (`grouped_bar`,
 * `stacked_bar`, `stacked_100_bar`, `combo`) и продвинутые (`gauge`, `funnel`,
 * `heatmap`, `treemap`, `scatter`).
 */
export function buildChartOption({
  chartType,
  tone,
  showLegend,
  showValues,
  targetValue,
  points,
  categories,
  series,
  heatmap,
  unit,
  canCrossFilter,
  activeKey,
  palette,
}: BuildChartOptionParams): ECBasicOption {
  const primaryColor = palette.charts[chartToneIndex(tone)] ?? palette.charts[0];
  const cursor = canCrossFilter ? 'pointer' : 'default';
  const crispState = { duration: 120, easing: 'cubicOut' as const };

  const baseTooltip = {
    confine: true,
    backgroundColor: palette.popover,
    borderColor: palette.border,
    borderWidth: 1,
    padding: [8, 12],
    textStyle: {
      color: palette.popoverForeground,
      fontFamily: palette.fontFamily,
      fontSize: 12,
    },
    extraCssText: 'border-radius: 10px; box-shadow: 0 6px 20px rgba(0,0,0,0.12);',
  };
  const axisLabelStyle = {
    color: palette.mutedForeground,
    fontFamily: palette.fontFamily,
    fontSize: 11,
  };
  const legendConfig = (visible: boolean) =>
    visible
      ? {
          bottom: 0,
          left: 'center',
          icon: 'circle',
          itemWidth: 8,
          itemHeight: 8,
          itemGap: 12,
          textStyle: {
            color: palette.mutedForeground,
            fontFamily: palette.fontFamily,
            fontSize: 12,
          },
        }
      : { show: false };

  const formatItemTooltip = (params: { name?: string; value?: number; percent?: number }) => {
    const label = escapeChartHtml(String(params.name ?? ''));
    const val = valueFormatter.format(Number(params.value ?? 0));
    const pct = typeof params.percent === 'number' ? ` (${params.percent}%)` : '';
    return `<div style="font-weight:600;margin-bottom:2px">${label}</div><div>${val}${escapeChartHtml(unit)}${pct}</div>`;
  };

  if (
    chartType === 'gauge' ||
    chartType === 'funnel' ||
    chartType === 'heatmap' ||
    chartType === 'treemap' ||
    chartType === 'scatter'
  ) {
    return buildAdvancedChartOption(chartType, {
      primaryColor,
      cursor,
      palette,
      baseTooltip,
      axisLabelStyle,
      points,
      heatmap,
      unit,
      activeKey,
      targetValue,
    });
  }

  if (chartType === 'donut' || chartType === 'pie') {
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

  // Многосерийные диаграммы (`grouped_bar`, `stacked_bar`, `stacked_100_bar`, `combo`).
  if (
    chartType === 'grouped_bar' ||
    chartType === 'stacked_bar' ||
    chartType === 'stacked_100_bar' ||
    chartType === 'combo'
  ) {
    const xCats = categories && categories.length > 0 ? categories : points.map((p) => p.label);
    const effectiveSeries: readonly ChartSeries[] =
      series && series.length > 0
        ? series
        : [
            {
              key: 'primary',
              label: 'Факт',
              values: points.map((p) => p.value),
              tone,
              renderAs: 'bar',
            },
            ...(points.some((p) => p.secondaryValue !== undefined)
              ? [
                  {
                    key: 'secondary',
                    label: 'План',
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
      grid: {
        top: 12,
        right: 12,
        bottom: legendVisible ? 34 : 22,
        left: 8,
        outerBoundsMode: 'same',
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

  const targetMarkLine =
    targetValue !== undefined
      ? {
          symbol: 'none',
          silent: true,
          lineStyle: { color: palette.charts[2], type: 'dashed', width: 1.5 },
          label: {
            formatter: `Цель: ${valueFormatter.format(targetValue)}`,
            color: palette.mutedForeground,
            fontSize: 11,
          },
          data: [{ yAxis: targetValue }],
        }
      : undefined;

  if (chartType === 'line' || chartType === 'area') {
    const isArea = chartType === 'area';
    return {
      animationDuration: 260,
      stateAnimation: crispState,
      tooltip: {
        ...baseTooltip,
        trigger: 'axis',
        axisPointer: {
          type: 'line',
          lineStyle: { color: palette.border, width: 1, type: 'dashed' },
        },
        formatter: (params: unknown) => {
          const list = Array.isArray(params) ? params : [params];
          const first = list[0] as { name?: string; value?: number } | undefined;
          if (!first) return '';
          const label = escapeChartHtml(String(first.name ?? ''));
          const val = valueFormatter.format(Number(first.value ?? 0));
          return `<div style="font-weight:600;margin-bottom:2px">${label}</div><div>${val}${escapeChartHtml(unit)}</div>`;
        },
      },
      grid: { top: 10, right: 14, bottom: 22, left: 8, outerBoundsMode: 'same' },
      xAxis: {
        type: 'category',
        boundaryGap: false,
        data: points.map((p) => p.label),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: axisLabelStyle,
      },
      yAxis: {
        type: 'value',
        splitLine: { lineStyle: { color: palette.border, type: 'dashed' } },
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: axisLabelStyle,
      },
      series: [
        {
          type: 'line',
          smooth: 0.25,
          symbol: 'circle',
          symbolSize: 7,
          cursor,
          lineStyle: { color: primaryColor, width: 2.5 },
          itemStyle: { color: primaryColor, borderColor: palette.card, borderWidth: 1.5 },
          areaStyle: isArea ? { color: primaryColor, opacity: 0.16 } : undefined,
          markLine: targetMarkLine,
          data: points.map((point) => {
            const isSelected = activeKey !== null && point.key === activeKey;
            const isDimmed = activeKey !== null && point.key !== activeKey;
            return {
              value: point.value,
              symbolSize: isSelected ? 10 : 7,
              itemStyle: {
                color: primaryColor,
                opacity: isDimmed ? 0.35 : 1,
                borderColor: palette.card,
                borderWidth: isSelected ? 2.5 : 1.5,
              },
            };
          }),
        },
      ],
    };
  }

  // Вертикальный столбчатый график (`bar`).
  return {
    animationDuration: 260,
    stateAnimation: crispState,
    tooltip: { ...baseTooltip, trigger: 'item', formatter: formatItemTooltip },
    grid: { top: 10, right: 12, bottom: 22, left: 8, outerBoundsMode: 'same' },
    xAxis: {
      type: 'category',
      data: points.map((p) => p.label),
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { ...axisLabelStyle, interval: 0, overflow: 'truncate', width: 84 },
    },
    yAxis: {
      type: 'value',
      splitLine: { lineStyle: { color: palette.border, type: 'dashed' } },
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: axisLabelStyle,
    },
    series: [
      {
        type: 'bar',
        barMaxWidth: 38,
        barCategoryGap: '20%',
        cursor,
        markLine: targetMarkLine,
        label: showValues
          ? { show: true, position: 'top', fontSize: 10, color: palette.mutedForeground }
          : undefined,
        emphasis: {
          focus: 'none',
          itemStyle: { shadowBlur: 10, shadowColor: 'rgba(0,0,0,0.16)' },
        },
        data: points.map((point) => {
          const isDimmed = activeKey !== null && point.key !== activeKey;
          return {
            value: point.value,
            itemStyle: {
              color: primaryColor,
              opacity: isDimmed ? 0.25 : 1,
              borderRadius: [6, 6, 0, 0],
            },
          };
        }),
      },
    ],
  };
}
