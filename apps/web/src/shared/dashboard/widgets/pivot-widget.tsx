import { ui, type DashboardWidget, type WidgetQueryPayload } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { formatDashboardValue } from './dashboard-value-format.js';

type PivotConfig = Extract<DashboardWidget, { kind: 'pivot' }>;
type PivotPayload = Extract<WidgetQueryPayload, { kind: 'pivot' }>;

interface PivotWidgetProps {
  widget: PivotConfig;
  data: PivotPayload;
  isEditing: boolean;
  onCellClick?: (rowLabel: string, colLabel: string) => void;
}

/**
 * Сводная таблица (Pivot, #1466): матрица Строки × Колонки с опциональной
 * тепловой подсветкой интенсивности, строкой и столбцом «Итого» и кликом в Drill-down.
 */
export function PivotWidget({ widget, data, isEditing, onCellClick }: PivotWidgetProps) {
  const flatValues = data.cells.flat().filter((v): v is number => typeof v === 'number');
  const maxVal = Math.max(1, ...flatValues);
  // При разных валютах не рисуем суммарные столбцы/строку «Итого», чтобы не складывать BYN и USD (#2040).
  const showTotals = widget.showTotals && data.warning !== 'mixed_currencies';

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {data.warning === 'mixed_currencies' ? (
        <p role="status" className="mb-1 shrink-0 text-[11px] leading-tight text-warning">
          {ui.reports.builder.mixedCurrenciesWarning}
        </p>
      ) : null}
      <div className="min-h-0 flex-1 overflow-auto border-t border-border/70 pt-1">
        <table className="w-full border-collapse text-xs">
          <thead>
            <tr className="border-b border-border text-muted-foreground">
              <th className="sticky top-0 left-0 z-10 bg-card px-2 py-1.5 text-left font-medium">
                {ui.reports.labels.pivotDimensionHeader}
              </th>
              {data.colLabels.map((col) => (
                <th
                  key={col}
                  className="sticky top-0 bg-card px-2 py-1.5 text-right font-medium whitespace-nowrap"
                >
                  {col}
                </th>
              ))}
              {showTotals ? (
                <th className="sticky top-0 bg-card px-2 py-1.5 text-right font-semibold text-foreground whitespace-nowrap">
                  {ui.reports.labels.pivotTotal}
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {data.rowLabels.map((rowLabel, rIdx) => (
              <tr key={rowLabel} className="border-b border-border/50 last:border-b-0">
                <td className="sticky left-0 bg-card px-2 py-1.5 font-medium text-foreground whitespace-nowrap">
                  {rowLabel}
                </td>
                {data.colLabels.map((colLabel, cIdx) => {
                  const val = data.cells[rIdx]?.[cIdx] ?? null;
                  const intensity =
                    widget.heatmapCells && val !== null && val > 0
                      ? Math.min(0.28, 0.05 + (val / maxVal) * 0.23)
                      : 0;
                  const clickable = !isEditing && val !== null && Boolean(onCellClick);
                  return (
                    <td
                      key={`${rIdx}-${cIdx}`}
                      onClick={clickable ? () => onCellClick?.(rowLabel, colLabel) : undefined}
                      className={cn(
                        'px-2 py-1.5 text-right font-mono whitespace-nowrap tabular-nums transition-colors',
                        val === null ? 'text-muted-foreground/50' : 'text-foreground',
                        clickable && 'cursor-pointer hover:ring-1 hover:ring-primary/40',
                      )}
                      style={
                        intensity > 0
                          ? {
                              backgroundColor: `color-mix(in oklch, var(--${widget.tone}) ${Math.round(intensity * 100)}%, transparent)`,
                            }
                          : undefined
                      }
                    >
                      {val === null ? '—' : formatDashboardValue(val, data.valueFormat)}
                    </td>
                  );
                })}
                {showTotals ? (
                  <td className="px-2 py-1.5 text-right font-mono font-semibold whitespace-nowrap text-foreground tabular-nums">
                    {formatDashboardValue(data.rowTotals[rIdx] ?? 0, data.valueFormat, data.unit)}
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
          {showTotals && data.rowLabels.length > 0 ? (
            <tfoot>
              <tr className="border-t border-border bg-muted/40 font-semibold">
                <td className="sticky left-0 bg-muted/40 px-2 py-1.5 text-foreground">
                  {ui.reports.labels.pivotTotal}
                </td>
                {data.colTotals.map((total, idx) => (
                  <td
                    key={idx}
                    className="px-2 py-1.5 text-right font-mono whitespace-nowrap text-foreground tabular-nums"
                  >
                    {formatDashboardValue(total, data.valueFormat)}
                  </td>
                ))}
                <td className="px-2 py-1.5 text-right font-mono whitespace-nowrap text-primary tabular-nums">
                  {formatDashboardValue(data.grandTotal, data.valueFormat, data.unit)}
                </td>
              </tr>
            </tfoot>
          ) : null}
        </table>
      </div>
    </div>
  );
}
