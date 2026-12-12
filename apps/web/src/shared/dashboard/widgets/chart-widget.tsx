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
import { EChartsCanvas, useEChartsThemePalette } from './echarts-canvas.js';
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
  const unit = data.unit ? ` ${data.unit}` : '';
  const filterDimension =
    widget.dataMode === 'builder'
      ? getBuilderGroupFilterDimension(widget.builderQuery?.groupBy?.field)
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

  const handleItemClick = useCallback(
    (dataIndex: number, multiSelect: boolean) => {
      const point = points[dataIndex];
      if (point) handleSelectPoint(point, multiSelect);
    },
    [handleSelectPoint, points],
  );

  const handleItemDoubleClick = useCallback(
    (dataIndex: number, seriesIndex?: number) => {
      if (isEditing || !onDrilldownPoint) return;
      const point = points[dataIndex];
      const seriesKey =
        seriesIndex !== undefined && data.series ? data.series[seriesIndex]?.key : undefined;
      onDrilldownPoint(point?.key, point?.label, seriesKey);
    },
    [data.series, isEditing, onDrilldownPoint, points],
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
      widget.chartType,
      widget.showLegend,
      widget.showValues,
      widget.targetValue,
      widget.tone,
    ],
  );

  const warningBanner =
    data.warning === 'mixed_currencies' ? (
      <p className="mb-1 text-[11px] text-warning">{ui.reports.builder.mixedCurrenciesWarning}</p>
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
        {/* Перемонтируем канвас при смене типа графика или видимости легенды:
            EChartsCanvas использует replaceMerge:['series'] для плавного обновления
            данных без мерцания, поэтому удалённые оси/легенду сбрасываем ключом (#1238). */}
        <EChartsCanvas
          key={`${widget.chartType}:${String(widget.showLegend)}`}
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
