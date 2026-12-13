import { useDroppable } from '@dnd-kit/core';
import { Plus } from 'lucide-react';
import { useMemo } from 'react';
import { calendarDayCount, ui } from '@nodus/contracts';
import { CountBadge } from '@nodus/ui/components/count-badge';
import { cn } from '@nodus/ui/lib/utils';

import { periodLabel } from '../../../../shared/ui/timeline/timeline-scale.js';
import type { CalendarControls, CalendarDay } from '../../lib/meeting-calendar.js';
import type { useMonthRange } from './use-month-range.js';

/**
 * Ячейка дня в месяце: число, создание встречи, приём переносимой встречи и выделение
 * периода протяжкой. Сами встречи лежат поверх ячеек дорожками недели (`MonthWeek`).
 */
export function MonthDay({
  day,
  index,
  calendar,
  select,
  busy,
}: {
  day: CalendarDay;
  /** Номер дня в неделе, с нуля. */
  index: number;
  calendar: CalendarControls;
  select: ReturnType<typeof useMonthRange>;
  /** Идёт перенос встречи: наведение на ячейку не подсвечивается. */
  busy: boolean;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: day.date });
  const { range } = select;
  const today = calendar.today === day.date;
  const outside = calendar.anchor.slice(0, 7) !== day.date.slice(0, 7);
  const label = useMemo(() => periodLabel('day', day.date), [day.date]);
  const count = day.events.length + day.deadlines.length + day.birthdays.length;
  const picked = !!range && range.from <= day.date && day.date <= range.to;
  return (
    <div
      ref={setNodeRef}
      data-month-day={day.date}
      onPointerEnter={() => select.enter(day.date)}
      style={{ gridColumn: index + 1, gridRow: '1 / -1' }}
      className={cn(
        'group/day relative min-w-0 border-b border-border/70',
        index !== 6 && 'border-r',
        day.weekend && 'bg-muted/35',
        today && 'bg-primary/[0.035]',
        isOver && 'bg-primary/[0.07] ring-1 ring-primary/45 ring-inset',
      )}
    >
      <button
        type="button"
        className="flex size-full flex-col items-center justify-start gap-1 py-2 md:hidden"
        aria-label={label}
        onClick={() => calendar.navigate(day.date, 'day')}
      >
        <span
          className={cn(
            'inline-flex size-8 items-center justify-center rounded-lg text-sm tabular-nums',
            outside && 'text-muted-foreground/60',
            today && 'bg-primary text-primary-foreground',
          )}
        >
          {Number(day.date.slice(-2))}
        </span>
        {count ? <CountBadge count={count} tone="muted" /> : null}
      </button>
      <div className="hidden md:block">
        <button
          type="button"
          className={cn('absolute inset-0', !range && !busy && 'hover:bg-accent/25')}
          aria-label={ui.calendar.meetings.newAt(label)}
          onPointerDown={(e) => select.start(e, day.date)}
          onClick={() => calendar.create(day.date)}
        >
          <Plus className="absolute top-2 right-2 size-[0.8rem] text-muted-foreground opacity-0 group-hover/day:opacity-100 focus-visible:opacity-100" />
        </button>
        <button
          type="button"
          aria-current={today ? 'date' : undefined}
          aria-label={label}
          onClick={() => calendar.navigate(day.date, 'day')}
          className={cn(
            'relative m-1 inline-flex size-[1.6rem] items-center justify-center rounded-lg optical-center text-sm font-medium tabular-nums hover:bg-accent',
            outside && 'text-muted-foreground/60',
            today && 'bg-primary text-primary-foreground hover:bg-primary-hover',
          )}
        >
          {Number(day.date.slice(-2))}
        </button>
        {picked && range ? (
          <div
            data-month-picked
            className={cn(
              'pointer-events-none absolute inset-0 z-10 border-y border-primary bg-primary/15',
              (day.date === range.from || index === 0) && 'rounded-l-md border-l',
              (day.date === range.to || index === 6) && 'rounded-r-md border-r',
            )}
          >
            {day.date === select.head ? (
              <span className="absolute top-1 right-1 rounded-md bg-primary px-1.5 text-xs text-primary-foreground tabular-nums">
                {ui.calendar.meetings.days(calendarDayCount(range.from, range.to))}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
