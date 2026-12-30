import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { ECharts } from 'echarts/core';
import {
  ui,
  type ChartPoint,
  type DashboardWidget,
  type WidgetQueryPayload,
} from '@nodus/contracts';

import {
  findActiveFilterValue,
  getBuilderGroupFilterDimension,
  getMetricFilterDimension,
  type ActiveCrossFilter,
} from '../model/cross-filter.js';
import { buildChartOption } from './chart-options.js';
import {
  EChartsCanvas,
  useEChartsThemePalette,
  type EChartsItemEventMeta,
} from './echarts-canvas.js';
import { HorizontalBarChart } from './horizontal-bar-chart.js';

type ChartConfig = Extract<DashboardWidget, { kind: 'chart' }>;
type ChartPayload = Extract<WidgetQueryPayload, { kind: 'chart' }>;

interface ChartWidgetProps {
  widget: ChartConfig;
  data: ChartPayload;
  isEditing?: boolean;
  crossFilters?: readonly ActiveCrossFilter[];
  onToggleCrossFilter?: (next: ActiveCrossFilter, multiSelect: boolean) => void;
  onDrilldownPoint?: (bucketKey?: string, bucketLabel?: string, seriesKey?: string) => void;
  /** Регистрация функции экспорта этого графика в PNG. */
  onRegisterExportPng?: (exporter: (() => void) | null) => void;
}

/**
 * Универсальный BI-график на базе `Apache ECharts 6.1` (15 типов, #1201, #1466):
 * кросс-фильтрация, двойной клик для Drill-down и экспорт графика в PNG (`pixelRatio: 2`).
 */
export function ChartWidget({
  widget,
  data,
  isEditing = false,
  crossFilters = [],
  onToggleCrossFilter,
  onDrilldownPoint,
  onRegisterExportPng,
}: ChartWidgetProps) {
  const palette = useEChartsThemePalette();
  const instanceRef = useRef<ECharts | null>(null);
  const points = data.points;
  const unit = data.unit ?? '';
  const isMultiSeries =
    widget.chartType === 'grouped_bar' ||
    widget.chartType === 'stacked_bar' ||
    widget.chartType === 'stacked_100_bar' ||
    widget.chartType === 'combo';
  // Односерийные графики рисуют `data.points` (первую меру `m_0`): при смешанных мерах берём её формат (#2070).
  const valueFormat =
    data.valueFormat ?? (!isMultiSeries ? data.series?.[0]?.valueFormat : undefined);
  const filterDimension =
    widget.dataMode === 'builder'
      ? getBuilderGroupFilterDimension(
          widget.builderQuery?.groupBy?.field,
          widget.builderQuery?.entity,
        )
      : getMetricFilterDimension(widget.metric);
  const canCrossFilter = !isEditing && Boolean(filterDimension && onToggleCrossFilter);
  const activeKey = findActiveFilterValue(crossFilters, filterDimension);

  // Регистрируем экспорт текущего ECharts-канваса в PNG с цветом фона карточки текущей темы.
  useEffect(() => {
    if (!onRegisterExportPng) return;
    if (widget.chartType === 'horizontal_bar') {
      onRegisterExportPng(null);
      return;
    }
    onRegisterExportPng(() => {
      const inst = instanceRef.current;
      if (!inst) return;
      const dataUrl = inst.getDataURL({
        type: 'png',
        pixelRatio: 2,
        backgroundColor: palette.card,
      });
      const link = document.createElement('a');
      link.href = dataUrl;
      link.download = `${widget.title.replace(/[^\p{L}\p{N}_-]+/gu, '_') || 'chart'}.png`;
      link.click();
    });
    return () => onRegisterExportPng(null);
  }, [onRegisterExportPng, palette.card, widget.chartType, widget.title]);

  const handleSelectPoint = useCallback(
    (point: ChartPoint, multiSelect: boolean) => {
      if (!canCrossFilter || !filterDimension || !onToggleCrossFilter) return;
      onToggleCrossFilter(
        {
          dimension: filterDimension,
          value: point.key,
          label: point.label,
          sourceWidgetId: widget.id,
        },
        multiSelect,
      );
    },
    [canCrossFilter, filterDimension, onToggleCrossFilter, widget.id],
  );

  /** Сопоставляет событие клика ECharts с реальной точкой и серией (с учётом `treemap` и `heatmap`). */
  const resolveInteraction = useCallback(
    (
      dataIndex: number,
      seriesIndex?: number,
      meta?: EChartsItemEventMeta,
    ): { point: ChartPoint | undefined; seriesKey: string | undefined } => {
      if (widget.chartType === 'treemap') {
        const raw = meta?.data as { pointKey?: unknown } | undefined;
        const point =
          typeof raw?.pointKey === 'string'
            ? points.find((p) => p.key === raw.pointKey)
            : undefined;
        return { point, seriesKey: undefined };
      }
      if (widget.chartType === 'heatmap') {
        const tuple = Array.isArray(meta?.value) ? meta.value : undefined;
        const xi = typeof tuple?.[0] === 'number' ? tuple[0] : undefined;
        const yi = typeof tuple?.[1] === 'number' ? tuple[1] : undefined;
        const point = xi !== undefined ? points[xi] : undefined;
        const seriesKey = yi !== undefined && data.series ? data.series[yi]?.key : undefined;
        return { point, seriesKey };
      }
      const point = points[dataIndex];
      const seriesKey =
        seriesIndex !== undefined && data.series ? data.series[seriesIndex]?.key : undefined;
      return { point, seriesKey };
    },
    [data.series, points, widget.chartType],
  );

  const handleItemClick = useCallback(
    (
      dataIndex: number,
      multiSelect: boolean,
      seriesIndex?: number,
      meta?: EChartsItemEventMeta,
    ) => {
      const { point } = resolveInteraction(dataIndex, seriesIndex, meta);
      if (point) handleSelectPoint(point, multiSelect);
    },
    [handleSelectPoint, resolveInteraction],
  );

  const handleItemDoubleClick = useCallback(
    (dataIndex: number, seriesIndex?: number, meta?: EChartsItemEventMeta) => {
      if (isEditing || !onDrilldownPoint) return;
      const { point, seriesKey } = resolveInteraction(dataIndex, seriesIndex, meta);
      if (point || seriesKey) onDrilldownPoint(point?.key, point?.label, seriesKey);
    },
    [isEditing, onDrilldownPoint, resolveInteraction],
  );

  const option = useMemo(
    () =>
      widget.chartType === 'horizontal_bar'
        ? null
        : buildChartOption({
            chartType: widget.chartType,
            tone: widget.tone,
            showLegend: widget.showLegend,
            showValues: widget.showValues,
            targetValue: widget.targetValue,
            points,
            categories: data.categories,
            series: data.series,
            heatmap: data.heatmap,
            unit,
            valueFormat,
            canCrossFilter,
            activeKey,
            palette,
          }),
    [
      activeKey,
      canCrossFilter,
      data.categories,
      data.heatmap,
      data.series,
      palette,
      points,
      unit,
      valueFormat,
      widget.chartType,
      widget.showLegend,
      widget.showValues,
      widget.targetValue,
      widget.tone,
    ],
  );

  const warningBanner =
    data.warning === 'mixed_currencies' ? (
      <p role="status" className="mb-1 shrink-0 text-[11px] leading-tight text-warning">
        {ui.reports.builder.mixedCurrenciesWarning}
      </p>
    ) : null;

  if (widget.chartType === 'horizontal_bar') {
    return (
      <div className="flex h-full flex-col">
        {warningBanner}
        <div className="min-h-0 flex-1">
          <HorizontalBarChart
            points={points}
            tone={widget.tone}
            unit={unit}
            valueFormat={valueFormat}
            canCrossFilter={canCrossFilter}
            activeKey={activeKey}
            onSelectPoint={handleSelectPoint}
            onDrilldownPoint={
              !isEditing && onDrilldownPoint
                ? (point) => onDrilldownPoint(point.key, point.label)
                : undefined
            }
          />
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full w-full flex-col">
      {warningBanner}
      <div className="min-h-[140px] flex-1">
        {/* Перемонтируем канвас при смене типа графика, видимости легенды или формата оси:
            EChartsCanvas использует replaceMerge:['series'] для плавного обновления
            данных без мерцания, поэтому удалённые оси/легенду и duration-тики сбрасываем ключом (#1238, #2070). */}
        <EChartsCanvas
          key={`${widget.chartType}:${String(widget.showLegend)}:${valueFormat ?? ''}`}
          option={option!}
          onItemClick={canCrossFilter ? handleItemClick : undefined}
          onItemDoubleClick={!isEditing && onDrilldownPoint ? handleItemDoubleClick : undefined}
          onInstanceReady={(inst) => {
            instanceRef.current = inst;
          }}
          ariaLabel={widget.title}
        />
      </div>
    </div>
  );
}
