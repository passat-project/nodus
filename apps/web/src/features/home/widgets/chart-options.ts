import type { ChartPoint, ChartTone, ChartType } from '@nodus/contracts';
import type { ECBasicOption } from 'echarts/types/dist/shared';

import type { EChartsThemePalette } from './echarts-canvas.js';

const valueFormatter = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });

/** Возвращает индекс цвета `0..5` для слота `chart-1..6`. */
function toneIndex(tone: ChartTone): number {
  const num = Number(tone.replace('chart-', ''));
  return Number.isFinite(num) && num >= 1 && num <= 6 ? num - 1 : 0;
}

/** Экранирует HTML-спецсимволы в тексте пользовательского тултипа ECharts. */
function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export interface BuildChartOptionParams {
  chartType: ChartType;
  tone: ChartTone;
  showLegend?: boolean;
  points: readonly ChartPoint[];
  unit: string;
  canCrossFilter: boolean;
  activeKey: string | null;
  palette: EChartsThemePalette;
}

/**
 * Строит конфигурацию `Apache ECharts 6.1` для всех 5 типов графиков (#1201):
 * - на `hover` используется `focus: 'none'` (подсвечивается только сам элемент
 *   под курсором без приглушения соседей — ноль мерцания и запаздывающих анимаций);
 * - приглушение невыбранных элементов (`opacity: 0.25`) включается только при
 *   клике (активный кросс-фильтр Power BI).
 */
export function buildChartOption({
  chartType,
  tone,
  showLegend,
  points,
  unit,
  canCrossFilter,
  activeKey,
  palette,
}: BuildChartOptionParams): ECBasicOption {
  const primaryColor = palette.charts[toneIndex(tone)] ?? palette.charts[0];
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
  const formatItemTooltip = (params: { name?: string; value?: number; percent?: number }) => {
    const label = escapeHtml(String(params.name ?? ''));
    const val = valueFormatter.format(Number(params.value ?? 0));
    const pct = typeof params.percent === 'number' ? ` (${params.percent}%)` : '';
    return `<div style="font-weight:600;margin-bottom:2px">${label}</div><div>${val}${escapeHtml(unit)}${pct}</div>`;
  };

  if (chartType === 'donut') {
    const legendVisible = showLegend ?? true;
    return {
      animationDuration: 260,
      animationEasing: 'cubicOut',
      stateAnimation: crispState,
      tooltip: { ...baseTooltip, trigger: 'item', formatter: formatItemTooltip },
      legend: legendVisible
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
        : { show: false },
      series: [
        {
          type: 'pie',
          radius: ['52%', '78%'],
          center: ['50%', legendVisible ? '43%' : '50%'],
          padAngle: 2,
          avoidLabelOverlap: true,
          cursor,
          selectedMode: false,
          itemStyle: {
            borderRadius: 6,
            borderColor: palette.card,
            borderWidth: 2,
          },
          label: { show: false },
          emphasis: {
            focus: 'none',
            scale: true,
            scaleSize: 4,
            itemStyle: {
              shadowBlur: 10,
              shadowColor: 'rgba(0,0,0,0.14)',
            },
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
          const label = escapeHtml(String(first.name ?? ''));
          const val = valueFormatter.format(Number(first.value ?? 0));
          return `<div style="font-weight:600;margin-bottom:2px">${label}</div><div>${val}${escapeHtml(unit)}</div>`;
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

  // Вертикальный столбчатый график (`bar`): focus:'none' полностью исключает
  // мерцание и запаздывающие анимации при проведении курсора по столбцам.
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
