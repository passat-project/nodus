import type { DashboardPeriod, DashboardWidget } from '@nodus/contracts';

import type { ActiveCrossFilter } from '../model/cross-filter.js';
import { buildCompactWidgets, sortWidgetsReadingOrder } from '../model/responsive-layout.js';
import { GRID_GAP_PX, ROW_HEIGHT_PX } from '../model/use-grid-pointer-interaction.js';
import { WidgetFrame } from '../widgets/widget-frame.js';

const noopWidgetAction = () => {};

interface DashboardAdaptiveViewProps {
  mode: 'compact' | 'stack';
  widgets: readonly DashboardWidget[];
  globalPeriod: DashboardPeriod;
  crossFilters: readonly ActiveCrossFilter[];
  onToggleCrossFilter?: (next: ActiveCrossFilter, multiSelect: boolean) => void;
}

/**
 * Адаптивное представление полотна вниз (Р4 #1466; режим «Две колонки» удалён):
 * - `compact` (760–1159px) — ряды из ≥3 узких плиток (`w <= 4`) раскладываются 2×2 (`w = 6`);
 * - `stack` (< 760px) — одна вертикальная колонка в естественном порядке чтения.
 */
export function DashboardAdaptiveView({
  mode,
  widgets,
  globalPeriod,
  crossFilters,
  onToggleCrossFilter,
}: DashboardAdaptiveViewProps) {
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
