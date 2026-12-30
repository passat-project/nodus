import type { ChartPoint, ChartTone, WidgetValueFormat } from '@nodus/contracts';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@nodus/ui/components/tooltip';
import { cn } from '@nodus/ui/lib/utils';

import { formatDashboardValue } from './dashboard-value-format.js';
import { chartToneVar } from './widget-icons.js';

const TONE_CYCLE: readonly ChartTone[] = [
  'chart-1',
  'chart-2',
  'chart-3',
  'chart-4',
  'chart-5',
  'chart-6',
];

interface HorizontalBarChartProps {
  points: readonly ChartPoint[];
  tone: ChartTone;
  unit: string;
  valueFormat?: WidgetValueFormat;
  canCrossFilter: boolean;
  activeKey: string | null;
  onSelectPoint?: (point: ChartPoint, multiSelect: boolean) => void;
  onDrilldownPoint?: (point: ChartPoint) => void;
}

/**
 * Горизонтальная столбчатая диаграмма (#1201, #1466): каждая строка — неразрывный
 * интерактивный элемент с полной шириной под длинные названия проектов и отделов.
 */
export function HorizontalBarChart({
  points,
  tone,
  unit,
  valueFormat,
  canCrossFilter,
  activeKey,
  onSelectPoint,
  onDrilldownPoint,
}: HorizontalBarChartProps) {
  const max = Math.max(...points.map((p) => p.value), 1);

  return (
    <TooltipProvider delayDuration={150}>
      <div className="flex h-full flex-col justify-between gap-1 overflow-y-auto pr-0.5">
        <div className="flex flex-col gap-1">
          {points.map((point, idx) => {
            const pct = Math.max(3, Math.round((point.value / max) * 100));
            const barColor =
              points.length <= 6
                ? chartToneVar(TONE_CYCLE[idx % TONE_CYCLE.length] ?? tone)
                : chartToneVar(tone);
            const isSelected = activeKey !== null && point.key === activeKey;
            const isDimmed = activeKey !== null && point.key !== activeKey;
            const formattedValue = formatDashboardValue(point.value, valueFormat, unit);

            return (
              <Tooltip key={point.key}>
                <TooltipTrigger asChild>
                  {canCrossFilter || onDrilldownPoint ? (
                    <button
                      type="button"
                      aria-pressed={canCrossFilter ? isSelected : undefined}
                      onClick={(e) => {
                        if (canCrossFilter) onSelectPoint?.(point, e.ctrlKey || e.metaKey);
                      }}
                      onDoubleClick={() => onDrilldownPoint?.(point)}
                      className={cn(
                        'flex w-full cursor-pointer flex-col gap-1.5 rounded-lg px-2 py-2 text-left transition-colors outline-none hover:bg-accent/55 focus-visible:ring-1 focus-visible:ring-ring',
                        isSelected && 'bg-primary/10 ring-1 ring-primary/35',
                        isDimmed && 'opacity-35 hover:opacity-75',
                      )}
                    >
                      <div className="flex w-full items-baseline justify-between gap-3">
                        <span className="min-w-0 flex-1 truncate text-body-xs font-medium text-foreground">
                          {point.label}
                        </span>
                        <span className="shrink-0 font-mono text-xs font-semibold text-foreground tabular-nums">
                          {formattedValue}
                        </span>
                      </div>
                      <div className="h-2.5 w-full overflow-hidden rounded-full bg-muted/80">
                        <div
                          className="h-full rounded-full transition-[width] duration-300 ease-out"
                          style={{ width: `${pct}%`, backgroundColor: barColor }}
                        />
                      </div>
                    </button>
                  ) : (
                    /* Неинтерактивная строка — обычный div (не disabled button), чтобы Radix Tooltip работал при наведении (#1939). */
                    <div
                      className={cn(
                        'flex w-full cursor-default flex-col gap-1.5 rounded-lg px-2 py-2 text-left transition-colors',
                        isSelected && 'bg-primary/10 ring-1 ring-primary/35',
                        isDimmed && 'opacity-35 hover:opacity-75',
                      )}
                    >
                      <div className="flex w-full items-baseline justify-between gap-3">
                        <span className="min-w-0 flex-1 truncate text-body-xs font-medium text-foreground">
                          {point.label}
                        </span>
                        <span className="shrink-0 font-mono text-xs font-semibold text-foreground tabular-nums">
                          {formattedValue}
                        </span>
                      </div>
                      <div className="h-2.5 w-full overflow-hidden rounded-full bg-muted/80">
                        <div
                          className="h-full rounded-full transition-[width] duration-300 ease-out"
                          style={{ width: `${pct}%`, backgroundColor: barColor }}
                        />
                      </div>
                    </div>
                  )}
                </TooltipTrigger>
                <TooltipContent side="top" className="max-w-md whitespace-normal">
                  <span>
                    {point.label} —{' '}
                    <strong className="font-mono tabular-nums">{formattedValue}</strong>
                  </span>
                </TooltipContent>
              </Tooltip>
            );
          })}
        </div>
      </div>
    </TooltipProvider>
  );
}
