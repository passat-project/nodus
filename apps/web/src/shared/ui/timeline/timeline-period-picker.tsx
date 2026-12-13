import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { ui } from '@nodus/contracts';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import { localIsoDay } from '../../lib/local-day.js';
import { DateTimePicker } from '../date-time-picker.js';
import type { TimelineScale } from './timeline-scale.js';

const MONTHS = Array.from({ length: 12 }, (_, index) => index + 1);

/**
 * Переход к периоду на общем таймлайне (#1097, #470):
 * для дня и недели открывает календарь `DateTimePicker`, для месяца — сетку месяцев,
 * для года — сетку лет. Используется внутри `TimelinePeriodNav`.
 *
 * Подпись не обрезается. `samples` — самые широкие подписи масштаба: они невидимо лежат
 * в той же ячейке и держат ширину кнопки постоянной, пока период листают.
 */
export function TimelinePeriodPicker({
  scale,
  anchor,
  label,
  samples,
  stretch = false,
  onPick,
}: {
  scale: TimelineScale;
  anchor: string;
  label: string;
  samples?: readonly string[];
  /** Занять всё место между стрелками (угловая ячейка таймлайна фиксированной ширины). */
  stretch?: boolean;
  onPick: (date: string) => void;
}) {
  const anchorYear = Number(anchor.slice(0, 4));
  const anchorMonth = Number(anchor.slice(5, 7));
  const [open, setOpen] = useState(false);
  const [year, setYear] = useState(() => anchorYear);
  const ariaLabel = `${ui.absences.pickPeriod}: ${label}`;
  const trigger = (
    <button
      type="button"
      aria-label={ariaLabel}
      className={cn(
        'grid justify-items-center rounded-md px-1.5 py-0.5 text-sm font-medium transition-colors hover:bg-accent focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none',
        stretch ? 'min-w-0 flex-1 text-center' : 'shrink-0 whitespace-nowrap',
      )}
    >
      {samples?.map((sample) => (
        <span
          key={sample}
          aria-hidden
          data-label={sample}
          className="invisible col-start-1 row-start-1 h-0 before:content-[attr(data-label)]"
        />
      ))}
      <span className="col-start-1 row-start-1">{label}</span>
    </button>
  );
  if (scale === 'day' || scale === 'week') {
    return (
      <DateTimePicker
        value={new Date(`${anchor}T00:00:00`)}
        onChange={(date) => {
          const picked = date ? localIsoDay(date) : null;
          if (picked) onPick(picked);
        }}
        ariaLabel={ariaLabel}
        withTime={false}
      >
        {trigger}
      </DateTimePicker>
    );
  }
  const pick = (month: number) => {
    const padded = String(month).padStart(2, '0');
    onPick(`${year}-${padded}-01`);
    setOpen(false);
  };
  const step = scale === 'year' ? 9 : 1;
  const yearRange = Array.from({ length: 9 }, (_, index) => year - 4 + index);
  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen) setYear(anchorYear);
        setOpen(nextOpen);
      }}
    >
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent align="start" className="w-[22rem] p-2">
        <div className="mb-1 flex items-center justify-between">
          <button
            type="button"
            aria-label={scale === 'year' ? ui.common.prevYears : ui.absences.prevYear}
            onClick={() => setYear((value) => value - step)}
            className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <ChevronLeft className="size-4" strokeWidth={1.75} />
          </button>
          <span className="font-mono text-sm font-medium tabular-nums">
            {scale === 'year' ? `${yearRange[0]} – ${yearRange[yearRange.length - 1]}` : year}
          </span>
          <button
            type="button"
            aria-label={scale === 'year' ? ui.common.nextYears : ui.absences.nextYear}
            onClick={() => setYear((value) => value + step)}
            className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <ChevronRight className="size-4" strokeWidth={1.75} />
          </button>
        </div>
        {scale === 'year' ? (
          <div className="grid grid-cols-3 gap-1">
            {yearRange.map((item) => {
              const active = item === anchorYear;
              return (
                <button
                  key={item}
                  type="button"
                  aria-current={active ? 'date' : undefined}
                  onClick={() => {
                    onPick(`${item}-01-01`);
                    setOpen(false);
                  }}
                  className={cn(
                    'rounded-md py-1.5 font-mono text-sm tabular-nums hover:bg-accent',
                    active ? 'bg-accent font-medium text-primary' : 'text-secondary-foreground',
                  )}
                >
                  {item}
                </button>
              );
            })}
          </div>
        ) : (
          <div className="grid grid-cols-3 gap-1">
            {MONTHS.map((month) => {
              const active = year === anchorYear && month === anchorMonth;
              return (
                <button
                  key={month}
                  type="button"
                  aria-current={active ? 'date' : undefined}
                  onClick={() => pick(month)}
                  className={cn(
                    'rounded-md px-1 py-1.5 text-sm hover:bg-accent',
                    active ? 'bg-accent font-medium text-primary' : 'text-secondary-foreground',
                  )}
                >
                  {new Date(Date.UTC(year, month - 1, 1))
                    .toLocaleDateString('ru-RU', { month: 'short', timeZone: 'UTC' })
                    .replace('.', '')}
                </button>
              );
            })}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
