import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { ui } from '@nodus/contracts';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import { localDay } from '../../../shared/absences/absence-status-store.js';
import { DateTimePicker } from '../../../shared/ui/date-time-picker.js';
import type { TimelineScale } from '../lib/timeline-scale.js';

const MONTHS = Array.from({ length: 12 }, (_, index) => index + 1);

/**
 * Переход к периоду (#1097): пикер говорит на языке выбранного масштаба —
 * месяц выбирает месяц, квартал квартал, год год. Календарь «любая дата» тут
 * не годится: крайний срок выбирают в задачах, а здесь нужен сам период.
 * Для дня и недели — календарь (там дата и есть период).
 */
export function AbsencesPeriodPicker({
  scale,
  anchor,
  label,
  onPick,
}: {
  scale: TimelineScale;
  anchor: string;
  label: string;
  onPick: (date: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [year, setYear] = useState(() => Number(anchor.slice(0, 4)));
  const ariaLabel = `${ui.absences.pickPeriod}: ${label}`;
  const trigger = (
    <button
      type="button"
      className="flex min-w-0 flex-1 items-center justify-center gap-1 rounded-md px-1 py-0.5 text-sm font-medium transition-colors hover:bg-accent focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
    >
      <span className="min-w-0 truncate">{label}</span>
    </button>
  );
  if (scale === 'day' || scale === 'week') {
    return (
      <DateTimePicker
        value={new Date(`${anchor}T00:00:00`)}
        onChange={(date) => date && onPick(localDay(date))}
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
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild aria-label={ariaLabel}>
        {trigger}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-2">
        <div className="mb-1 flex items-center justify-between">
          <button
            type="button"
            aria-label={ui.absences.prevPeriod}
            onClick={() => setYear((value) => value - 1)}
            className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <ChevronLeft className="size-4" strokeWidth={1.75} />
          </button>
          <span className="font-mono text-sm font-medium tabular-nums">{year}</span>
          <button
            type="button"
            aria-label={ui.absences.nextPeriod}
            onClick={() => setYear((value) => value + 1)}
            className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <ChevronRight className="size-4" strokeWidth={1.75} />
          </button>
        </div>
        {scale === 'year' ? (
          <div className="grid grid-cols-3 gap-1">
            {Array.from({ length: 9 }, (_, index) => year - 4 + index).map((item) => (
              <button
                key={item}
                type="button"
                onClick={() => {
                  onPick(`${item}-01-01`);
                  setOpen(false);
                }}
                className={cn(
                  'rounded-md py-1.5 font-mono text-sm tabular-nums hover:bg-accent',
                  item === year ? 'text-primary' : 'text-secondary-foreground',
                )}
              >
                {item}
              </button>
            ))}
          </div>
        ) : scale === 'quarter' ? (
          <div className="grid grid-cols-2 gap-1">
            {[1, 2, 3, 4].map((quarter) => (
              <button
                key={quarter}
                type="button"
                onClick={() => pick((quarter - 1) * 3 + 1)}
                className="rounded-md px-2 py-1.5 text-sm text-secondary-foreground hover:bg-accent"
              >
                {ui.absences.quarter(quarter, year)}
              </button>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-3 gap-1">
            {MONTHS.map((month) => (
              <button
                key={month}
                type="button"
                onClick={() => pick(month)}
                className="rounded-md px-1 py-1.5 text-sm text-secondary-foreground hover:bg-accent"
              >
                {new Date(Date.UTC(year, month - 1, 1))
                  .toLocaleDateString('ru-RU', { month: 'short', timeZone: 'UTC' })
                  .replace('.', '')}
              </button>
            ))}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
