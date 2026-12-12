import { useCallback, useMemo } from 'react';
import type { ChartPoint, DashboardWidget, WidgetQueryPayload } from '@nodus/contracts';

import {
  findActiveFilterValue,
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
}

/**
 * Универсальный BI-график на базе `Apache ECharts 6.1` (#1201, ADR-0058):
 * - 5 типов: `bar`, `horizontal_bar`, `line`, `area`, `donut`;
 * - плавная инертность ховера (`stateAnimation`) без серых прямоугольников и focus-рамок;
 * - Power BI кросс-фильтрация кликами (обычный клик + `Ctrl/Cmd` мультивыбор).
 */
export function ChartWidget({
  widget,
  data,
  isEditing = false,
  crossFilters = [],
  onToggleCrossFilter,
}: ChartWidgetProps) {
  const palette = useEChartsThemePalette();
  const points = data.points;
  const unit = data.unit ? ` ${data.unit}` : '';
  const filterDimension = getMetricFilterDimension(widget.metric);
  const canCrossFilter = !isEditing && Boolean(filterDimension && onToggleCrossFilter);
  const activeKey = findActiveFilterValue(crossFilters, filterDimension);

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

  const option = useMemo(
    () =>
      widget.chartType === 'horizontal_bar'
        ? null
        : buildChartOption({
            chartType: widget.chartType,
            tone: widget.tone,
            showLegend: widget.showLegend,
            points,
            unit,
            canCrossFilter,
            activeKey,
            palette,
          }),
    [
      activeKey,
      canCrossFilter,
      palette,
      points,
      unit,
      widget.chartType,
      widget.showLegend,
      widget.tone,
    ],
  );

  if (widget.chartType === 'horizontal_bar') {
    return (
      <HorizontalBarChart
        points={points}
        tone={widget.tone}
        unit={unit}
        canCrossFilter={canCrossFilter}
        activeKey={activeKey}
        onSelectPoint={handleSelectPoint}
      />
    );
  }

  return (
    <div className="h-full w-full min-h-[140px]">
      {/* Перемонтируем канвас при смене типа графика или видимости легенды:
          EChartsCanvas использует replaceMerge:['series'] для плавного обновления
          данных без мерцания, поэтому удалённые оси/легенду нужно сбросить ключом */}
      <EChartsCanvas
        key={`${widget.chartType}:${String(widget.showLegend)}`}
        option={option!}
        onItemClick={canCrossFilter ? handleItemClick : undefined}
        ariaLabel={widget.title}
      />
    </div>
  );
}
