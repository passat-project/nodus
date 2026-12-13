import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useMemo } from 'react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import { TimelinePeriodPicker } from './timeline-period-picker.js';
import { periodLabel, periodLabelSamples, type TimelineScale } from './timeline-scale.js';

/**
 * Навигация по периоду — одна на календарь встреч, график отсутствий и ресурсы:
 * стрелки листают на единицу масштаба, подпись между ними открывает переход к дате.
 *
 * Стрелки не двигаются при листании. В строке инструментов место под подпись равно самой
 * широкой подписи текущего масштаба, поэтому стрелки стоят вплотную к ней. В угловой
 * ячейке таймлайна (`stretch`) стрелки прижаты к краям ячейки.
 */
export function TimelinePeriodNav({
  scale,
  anchor,
  label = periodLabel(scale, anchor),
  stretch = false,
  className,
  onShift,
  onPick,
}: {
  scale: TimelineScale;
  anchor: string;
  /** Своя подпись, если период не совпадает с масштабом (список на 30 дней). */
  label?: string;
  stretch?: boolean;
  className?: string;
  onShift: (direction: -1 | 1) => void;
  onPick: (date: string) => void;
}) {
  const samples = useMemo(
    () => (stretch ? undefined : periodLabelSamples(scale, anchor)),
    [stretch, scale, anchor],
  );
  return (
    <div
      className={cn('flex min-w-0 items-center gap-0.5 tabular-nums', className)}
      data-period-nav
    >
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        aria-label={ui.absences.prevPeriod}
        title={ui.absences.prevPeriod}
        onClick={() => onShift(-1)}
      >
        <ChevronLeft />
      </Button>
      <TimelinePeriodPicker
        scale={scale}
        anchor={anchor}
        label={label}
        samples={samples}
        stretch={stretch}
        onPick={onPick}
      />
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        aria-label={ui.absences.nextPeriod}
        title={ui.absences.nextPeriod}
        onClick={() => onShift(1)}
      >
        <ChevronRight />
      </Button>
    </div>
  );
}
