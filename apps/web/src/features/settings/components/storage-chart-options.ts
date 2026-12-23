import {
  ui,
  type StorageCategoryBucket,
  type StorageFileCategory,
  type StorageMonthlyPoint,
  type StorageSource,
  type StorageSourceBucket,
} from '@nodus/contracts';
import type { ECBasicOption } from 'echarts/types/dist/shared';

import type { EChartsThemePalette } from '../../../shared/charts/echarts-canvas.js';
import { formatStorageBytes } from '../../../shared/lib/format.js';

const strings = ui.portalSettings.storage;
const GB = 1024 * 1024 * 1024;

function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function baseTooltip(palette: EChartsThemePalette) {
  return {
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
}

/** Кольцевая диаграмма «По источникам» (#1238): клик фильтрует таблицу файлов. */
export function buildSourceDonutOption(
  buckets: readonly StorageSourceBucket[],
  activeSource: StorageSource | undefined,
  palette: EChartsThemePalette,
): ECBasicOption {
  const top = buckets.slice(0, 6);
  return {
    animationDuration: 240,
    animationEasing: 'cubicOut',
    tooltip: {
      ...baseTooltip(palette),
      trigger: 'item',
      formatter: (params: {
        name?: string;
        value?: number;
        percent?: number;
        data?: { count?: number };
      }) => {
        const label = escapeHtml(String(params.name ?? ''));
        const bytes = formatStorageBytes(Number(params.value ?? 0));
        const pct = typeof params.percent === 'number' ? ` (${params.percent}%)` : '';
        const count = params.data?.count ?? 0;
        return `<div style="font-weight:600;margin-bottom:2px">${label}</div><div>${bytes}${pct} · ${count}</div>`;
      },
    },
    legend: {
      orient: 'vertical',
      right: 4,
      top: 'middle',
      icon: 'circle',
      itemWidth: 8,
      itemHeight: 8,
      itemGap: 7,
      textStyle: {
        color: palette.mutedForeground,
        fontFamily: palette.fontFamily,
        fontSize: 12,
      },
    },
    series: [
      {
        type: 'pie',
        radius: ['52%', '80%'],
        center: ['28%', '50%'],
        padAngle: 2,
        cursor: 'pointer',
        selectedMode: false,
        itemStyle: {
          borderRadius: 5,
          borderColor: palette.card,
          borderWidth: 2,
        },
        label: { show: false },
        emphasis: { focus: 'none', scale: true, scaleSize: 3 },
        data: top.map((bucket, idx) => {
          const isDimmed = activeSource !== undefined && bucket.source !== activeSource;
          return {
            name: strings.sources[bucket.source],
            value: bucket.bytes,
            count: bucket.count,
            itemStyle: {
              color: palette.charts[idx % palette.charts.length],
              opacity: isDimmed ? 0.25 : 1,
            },
          };
        }),
      },
    ],
  };
}

/** Горизонтальные столбцы «По типам файлов» (#1238): клик фильтрует таблицу. */
export function buildCategoryBarsOption(
  buckets: readonly StorageCategoryBucket[],
  activeCategory: StorageFileCategory | undefined,
  palette: EChartsThemePalette,
): ECBasicOption {
  const ordered = [...buckets].slice(0, 6).reverse();
  return {
    animationDuration: 240,
    animationEasing: 'cubicOut',
    // Подписи оси внутри границ сетки (канон ECharts 6, containLabel deprecated, #1647).
    grid: {
      left: 4,
      right: 56,
      top: 6,
      bottom: 6,
      outerBoundsMode: 'same',
      outerBoundsContain: 'axisLabel',
    },
    tooltip: {
      ...baseTooltip(palette),
      trigger: 'axis',
      axisPointer: { type: 'none' },
      formatter: (params: Array<{ name?: string; value?: number; data?: { count?: number } }>) => {
        const item = params[0];
        if (!item) return '';
        const label = escapeHtml(String(item.name ?? ''));
        const bytes = formatStorageBytes(Number(item.value ?? 0));
        const count = item.data?.count ?? 0;
        return `<div style="font-weight:600;margin-bottom:2px">${label}</div><div>${bytes} · ${count}</div>`;
      },
    },
    xAxis: { type: 'value', show: false },
    yAxis: {
      type: 'category',
      data: ordered.map((b) => strings.categories[b.category]),
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        color: palette.mutedForeground,
        fontFamily: palette.fontFamily,
        fontSize: 12,
      },
    },
    series: [
      {
        type: 'bar',
        barMaxWidth: 14,
        cursor: 'pointer',
        label: {
          show: true,
          position: 'right',
          color: palette.mutedForeground,
          fontFamily: palette.fontFamily,
          fontSize: 11,
          formatter: (p: { value?: number }) => formatStorageBytes(Number(p.value ?? 0)),
        },
        data: ordered.map((b, idx) => {
          const isDimmed = activeCategory !== undefined && b.category !== activeCategory;
          return {
            value: b.bytes,
            count: b.count,
            itemStyle: {
              color: palette.charts[idx % palette.charts.length],
              opacity: isDimmed ? 0.25 : 1,
              borderRadius: [0, 4, 4, 0],
            },
          };
        }),
      },
    ],
  };
}

/** Плавный линейный график прироста хранилища за последние 6 месяцев (#1238). */
export function buildMonthlyGrowthOption(
  points: readonly StorageMonthlyPoint[],
  palette: EChartsThemePalette,
): ECBasicOption {
  const accent = palette.charts[0];
  const maxBytes = points.reduce((m, p) => Math.max(m, p.addedBytes), 0);
  const useMb = maxBytes < GB;
  const divisor = useMb ? 1024 * 1024 : GB;
  const unitLabel = useMb ? ui.common.sizeMb : ui.common.sizeGb;
  return {
    animationDuration: 240,
    animationEasing: 'cubicOut',
    // Подписи оси внутри границ сетки (канон ECharts 6, containLabel deprecated, #1647).
    grid: {
      left: 6,
      right: 10,
      top: 14,
      bottom: 4,
      outerBoundsMode: 'same',
      outerBoundsContain: 'axisLabel',
    },
    tooltip: {
      ...baseTooltip(palette),
      trigger: 'axis',
      formatter: (
        params: Array<{ name?: string; data?: { rawBytes?: number; filesCount?: number } }>,
      ) => {
        const item = params[0];
        if (!item) return '';
        const label = escapeHtml(String(item.name ?? ''));
        const bytes = formatStorageBytes(item.data?.rawBytes ?? 0);
        const count = item.data?.filesCount ?? 0;
        return `<div style="font-weight:600;margin-bottom:2px">${label}</div><div>+${bytes} · ${count}</div>`;
      },
    },
    xAxis: {
      type: 'category',
      boundaryGap: false,
      data: points.map((p) => p.month.slice(5)),
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: palette.mutedForeground, fontFamily: palette.fontFamily, fontSize: 11 },
    },
    yAxis: {
      type: 'value',
      splitNumber: 3,
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: { lineStyle: { color: palette.border, type: 'dashed' } },
      axisLabel: {
        color: palette.mutedForeground,
        fontFamily: palette.fontFamily,
        fontSize: 11,
        formatter: (v: number) => `${v} ${unitLabel}`,
      },
    },
    series: [
      {
        name: strings.charts.addedSeries,
        type: 'line',
        smooth: true,
        symbolSize: 6,
        lineStyle: { width: 2, color: accent },
        itemStyle: { color: accent },
        areaStyle: { color: accent, opacity: 0.14 },
        data: points.map((p) => ({
          value: Number((p.addedBytes / divisor).toFixed(1)),
          rawBytes: p.addedBytes,
          filesCount: p.filesCount,
        })),
      },
    ],
  };
}
