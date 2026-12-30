import {
  ui,
  type ChartHeatmap,
  type ChartPoint,
  type ChartSeries,
  type ChartTone,
  type ChartType,
  type WidgetValueFormat,
} from '@nodus/contracts';
import type { ECBasicOption } from 'echarts/types/dist/shared';

import {
  buildAdvancedChartOption,
  chartToneIndex,
  escapeChartHtml,
} from './chart-options-advanced.js';
import { buildDonutPieChartOption, buildMultiSeriesChartOption } from './chart-options-extended.js';
import {
  buildDurationYAxis,
  formatDashboardValue,
  resolveTargetForFormat,
} from './dashboard-value-format.js';
import type { EChartsThemePalette } from './echarts-canvas.js';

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
  valueFormat?: WidgetValueFormat;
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
  valueFormat,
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
          // scroll (#1538): на узкой диаграмме легенда переносится, а не
          // вылезает за границы карточки.
          type: 'scroll' as const,
          bottom: 0,
          left: 'center',
          icon: 'circle',
          itemWidth: 8,
          itemHeight: 8,
          itemGap: 12,
          // Пейджер scroll-легенды в токенах темы: библиотечные дефолты —
          // фикс-синий, не реагирующий на переключение темы портала.
          pageIconColor: palette.mutedForeground,
          pageIconInactiveColor: palette.border,
          pageTextStyle: { color: palette.mutedForeground },
          textStyle: {
            color: palette.mutedForeground,
            fontFamily: palette.fontFamily,
            fontSize: 12,
          },
        }
      : { show: false };

  const formatVal = (raw: number) => formatDashboardValue(raw, valueFormat, unit);

  const formatItemTooltip = (params: { name?: string; value?: number; percent?: number }) => {
    const label = escapeChartHtml(String(params.name ?? ''));
    const val = escapeChartHtml(formatVal(Number(params.value ?? 0)));
    const pct = typeof params.percent === 'number' ? ` (${params.percent}%)` : '';
    return `<div style="font-weight:600;margin-bottom:2px">${label}</div><div>${val}${pct}</div>`;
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
      valueFormat,
      activeKey,
      targetValue,
    });
  }

  const extendedCtx = {
    primaryColor,
    cursor,
    palette,
    baseTooltip,
    axisLabelStyle,
    crispState,
    legendConfig,
    points,
    unit,
    valueFormat,
    showLegend,
    showValues,
    activeKey,
  };

  if (chartType === 'donut' || chartType === 'pie') {
    return buildDonutPieChartOption(chartType, { ...extendedCtx, formatItemTooltip });
  }

  if (
    chartType === 'grouped_bar' ||
    chartType === 'stacked_bar' ||
    chartType === 'stacked_100_bar' ||
    chartType === 'combo'
  ) {
    return buildMultiSeriesChartOption(chartType, { ...extendedCtx, tone, categories, series });
  }

  const effectiveTarget = resolveTargetForFormat(targetValue, valueFormat);
  const targetMarkLine =
    effectiveTarget !== undefined
      ? {
          symbol: 'none',
          silent: true,
          lineStyle: { color: palette.charts[2], type: 'dashed', width: 1.5 },
          label: {
            formatter: `${ui.reports.labels.chartTargetPrefix} ${formatVal(effectiveTarget)}`,
            color: palette.mutedForeground,
            fontSize: 11,
          },
          data: [{ yAxis: effectiveTarget }],
        }
      : undefined;

  const maxY = Math.max(0, ...points.map((p) => p.value), effectiveTarget ?? 0);
  const yAxisOption =
    valueFormat === 'duration_minutes'
      ? buildDurationYAxis(maxY, axisLabelStyle, palette.border)
      : {
          type: 'value' as const,
          splitLine: { lineStyle: { color: palette.border, type: 'dashed' as const } },
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: axisLabelStyle,
        };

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
          const val = escapeChartHtml(formatVal(Number(first.value ?? 0)));
          return `<div style="font-weight:600;margin-bottom:2px">${label}</div><div>${val}</div>`;
        },
      },
      // outerBoundsContain (#1538): подписи осей учитываются в границах сетки
      // и не заходят на рамку виджета при малой ширине (канон ECharts 6;
      // containLabel deprecated и перекрывается outerBoundsMode).
      grid: {
        top: 10,
        right: 14,
        bottom: 22,
        left: 8,
        outerBoundsMode: 'same',
        outerBoundsContain: 'axisLabel',
      },
      xAxis: {
        type: 'category',
        boundaryGap: false,
        data: points.map((p) => p.label),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: axisLabelStyle,
      },
      yAxis: yAxisOption,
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
    grid: {
      top: 10,
      right: 12,
      bottom: 22,
      left: 8,
      outerBoundsMode: 'same',
      outerBoundsContain: 'axisLabel',
    },
    xAxis: {
      type: 'category',
      data: points.map((p) => p.label),
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { ...axisLabelStyle, interval: 0, overflow: 'truncate', width: 84 },
    },
    yAxis: yAxisOption,
    series: [
      {
        type: 'bar',
        barMaxWidth: 38,
        barCategoryGap: '20%',
        cursor,
        markLine: targetMarkLine,
        label: showValues
          ? {
              show: true,
              position: 'top',
              fontSize: 10,
              color: palette.mutedForeground,
              formatter: (p: { value?: number }) => formatVal(Number(p.value ?? 0)),
            }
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
