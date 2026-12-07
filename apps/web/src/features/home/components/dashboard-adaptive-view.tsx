import type { DashboardPeriod, DashboardWidget } from '@nodus/contracts';

import type { ActiveCrossFilter } from '../model/cross-filter.js';
import {
  buildCompactWidgets,
  sortWidgetsReadingOrder,
  type DualWingLayout,
  type WingWidget,
} from '../model/responsive-layout.js';
import { GRID_GAP_PX, ROW_HEIGHT_PX } from '../model/use-grid-pointer-interaction.js';
import { WidgetFrame } from '../widgets/widget-frame.js';

/** Заглушка колбэков редактирования для строгого View-режима адаптивного полотна. */
const noopWidgetAction = () => {};

interface DashboardAdaptiveViewProps {
  mode: 'dual' | 'compact' | 'stack';
  widgets: readonly DashboardWidget[];
  dualLayout: DualWingLayout | null;
  globalPeriod: DashboardPeriod;
  crossFilters: readonly ActiveCrossFilter[];
  onToggleCrossFilter?: (next: ActiveCrossFilter, multiSelect: boolean) => void;
}

/** Рендерит одно 12-колоночное крыло в ультрашироком двухпоточном режиме (Command Center). */
function WingGrid({
  items,
  globalPeriod,
  crossFilters,
  onToggleCrossFilter,
}: {
  items: readonly WingWidget[];
  globalPeriod: DashboardPeriod;
  crossFilters: readonly ActiveCrossFilter[];
  onToggleCrossFilter?: (next: ActiveCrossFilter, multiSelect: boolean) => void;
}) {
  return (
    <div
      className="nodus-dashboard-grid grid min-w-0 grid-cols-12 gap-4"
      style={{ gridAutoRows: `${ROW_HEIGHT_PX}px` }}
    >
      {items.map(({ widget, y, h }) => (
        <div
          key={widget.id}
          data-grid-item-id={widget.id}
          className="nodus-grid-item relative min-w-0"
          style={{
            gridColumn: `${widget.layout.x + 1} / span ${widget.layout.w}`,
            gridRow: `${y + 1} / span ${h}`,
          }}
        >
          <WidgetFrame
            widget={widget}
            globalPeriod={globalPeriod}
            isEditing={false}
            isSelected={false}
            crossFilters={crossFilters}
            onToggleCrossFilter={onToggleCrossFilter}
            onSelect={noopWidgetAction}
            onDuplicate={noopWidgetAction}
            onRemove={noopWidgetAction}
          />
        </div>
      ))}
    </div>
  );
}

/**
 * Адаптивное представление Главной в View-режиме (#1201):
 * - `dual` (≥ 2000px: 2K / Ultrawide 21:9) — два сбалансированных 12-колоночных
 *   крыла рядом без «колбасок» и пустых полей по бокам;
 * - `compact` (760–1159px: ноутбуки и масштабы 125–150%) — ряды из ≥ 3 узких
 *   плиток (`w <= 4`, например 4 KPI) перестраиваются в 2×2 по `w = 6` без обрезки текста;
 * - `stack` (< 760px: узкое окно / сплит-скрин) — одна вертикальная колонка в
 *   порядке чтения с сохранением пропорциональной высоты каждого виджета.
 */
export function DashboardAdaptiveView({
  mode,
  widgets,
  dualLayout,
  globalPeriod,
  crossFilters,
  onToggleCrossFilter,
}: DashboardAdaptiveViewProps) {
  if (mode === 'dual' && dualLayout) {
    return (
      <div
        data-dashboard-layout="dual"
        className="grid min-w-0 flex-1 grid-cols-2 items-start gap-5"
      >
        <WingGrid
          items={dualLayout.left}
          globalPeriod={globalPeriod}
          crossFilters={crossFilters}
          onToggleCrossFilter={onToggleCrossFilter}
        />
        <WingGrid
          items={dualLayout.right}
          globalPeriod={globalPeriod}
          crossFilters={crossFilters}
          onToggleCrossFilter={onToggleCrossFilter}
        />
      </div>
    );
  }

  if (mode === 'compact') {
    const compactItems = buildCompactWidgets(widgets);
    return (
      <div
        data-dashboard-layout="compact"
        className="nodus-dashboard-grid grid min-w-0 flex-1 grid-cols-12 gap-4"
        style={{ gridAutoRows: `${ROW_HEIGHT_PX}px` }}
      >
        {compactItems.map(({ widget, x, y, w, h }) => (
          <div
            key={widget.id}
            data-grid-item-id={widget.id}
            className="nodus-grid-item relative min-w-0"
            style={{
              gridColumn: `${x + 1} / span ${w}`,
              gridRow: `${y + 1} / span ${h}`,
            }}
          >
            <WidgetFrame
              widget={widget}
              globalPeriod={globalPeriod}
              isEditing={false}
              isSelected={false}
              crossFilters={crossFilters}
              onToggleCrossFilter={onToggleCrossFilter}
              onSelect={noopWidgetAction}
              onDuplicate={noopWidgetAction}
              onRemove={noopWidgetAction}
            />
          </div>
        ))}
      </div>
    );
  }

  const ordered = sortWidgetsReadingOrder(widgets);
  return (
    <div data-dashboard-layout="stack" className="flex min-w-0 flex-1 flex-col gap-4">
      {ordered.map((widget) => {
        const minHeight =
          widget.layout.h * ROW_HEIGHT_PX + Math.max(0, widget.layout.h - 1) * GRID_GAP_PX;
        // Для графиков оставляем фиксированную высоту контейнера ECharts, для KPI —
        // компактную высоту (без пустых провалов), для остальных — `minHeight` (#1283).
        const isChartWidget = widget.kind === 'chart';
        const stackHeight = widget.kind === 'kpi' ? Math.min(minHeight, 112) : minHeight;
        return (
          <div
            key={widget.id}
            data-grid-item-id={widget.id}
            className="min-w-0"
            style={isChartWidget ? { height: `${minHeight}px` } : { minHeight: `${stackHeight}px` }}
          >
            <WidgetFrame
              widget={widget}
              globalPeriod={globalPeriod}
              isEditing={false}
              isSelected={false}
              crossFilters={crossFilters}
              onToggleCrossFilter={onToggleCrossFilter}
              onSelect={noopWidgetAction}
              onDuplicate={noopWidgetAction}
              onRemove={noopWidgetAction}
            />
          </div>
        );
      })}
    </div>
  );
}
