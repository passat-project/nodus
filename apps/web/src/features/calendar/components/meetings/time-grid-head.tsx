import { useDroppable } from '@dnd-kit/core';
import { useMemo } from 'react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { periodLabel } from '../../../../shared/ui/timeline/timeline-scale.js';
import { isBanner, type CalendarControls, type CalendarDay } from '../../lib/meeting-calendar.js';
import { laneEntries, laneWindow, type LaneMove } from '../../lib/meeting-lanes.js';
import { LaneItems } from './lane-items.js';

const t = ui.calendar.meetings;
/** Дорожек в шапке: остальное — в «Ещё N», чтобы шапка не съедала сетку часов. */
const HEAD_LANES = 2;
const fullDate = new Intl.DateTimeFormat('ru-RU', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

function dayTitle(day: string) {
  const text = fullDate.format(new Date(day)).replace(/\s+г\.$/, '');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function DayHead({
  day,
  column,
  calendar,
  inWeek,
}: {
  day: CalendarDay;
  column: number;
  calendar: CalendarControls;
  inWeek: boolean;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: day.date });
  const current = day.date === calendar.today;
  const name = ui.common.weekdaysShort[(new Date(day.date).getUTCDay() + 6) % 7];
  return (
    <div
      ref={setNodeRef}
      style={{ gridColumn: column, gridRow: '1 / -1' }}
      className={cn(
        'min-w-0 border-l border-border/75',
        inWeek && day.weekend && 'bg-muted/40',
        inWeek && current && 'bg-primary/[0.04]',
        isOver && 'bg-primary/[0.07]',
      )}
    >
      <div className="flex h-11 items-center justify-center">
        {!inWeek ? (
          <h2 className="px-2 text-center text-base font-semibold tabular-nums">
            {dayTitle(day.date)}
          </h2>
        ) : (
          <button
            type="button"
            aria-label={periodLabel('day', day.date)}
            aria-current={current ? 'date' : undefined}
            className="flex items-center gap-1.5 rounded-lg px-1.5 py-0.5 hover:bg-accent"
            onClick={() => calendar.navigate(day.date, 'day')}
          >
            <span
              className={cn(
                'text-label font-medium text-muted-foreground',
                current && 'text-primary',
              )}
            >
              {name}
            </span>
            <span
              className={cn(
                'inline-flex items-center justify-center optical-center text-base font-semibold tabular-nums',
                day.weekend && 'text-muted-foreground',
                current && 'text-primary',
              )}
            >
              {Number(day.date.slice(-2))}
            </span>
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * Шапка сетки часов: дни и под ними полосы встреч на весь день и от суток, дни рождения
 * и сроки задач. Встреча на несколько дней — одна полоса через колонки; в неделе её можно
 * перетащить на другой день.
 */
export function TimeGridHead({
  days,
  calendar,
  gridTemplateColumns,
  move,
}: {
  days: CalendarDay[];
  calendar: CalendarControls;
  gridTemplateColumns: string;
  move: LaneMove | null;
}) {
  const inWeek = days.length === 7;
  const entries = useMemo(() => laneEntries(days, move, isBanner), [days, move]);
  const { used, hidden, pinned } = laneWindow(entries, HEAD_LANES, days.length);
  const more = !!pinned || hidden.some(Boolean);
  const rows = [
    '2.75rem',
    used ? `repeat(${used}, 1.375rem)` : '',
    more ? '1.375rem' : '',
    used ? '0.125rem' : '',
  ];
  return (
    <div
      className="sticky top-0 z-30 grid border-b border-border bg-card"
      style={{ gridTemplateColumns, gridTemplateRows: rows.filter(Boolean).join(' ') }}
      data-meeting-head
    >
      <div
        className="sticky left-0 z-10 flex items-center justify-center border-r border-border bg-card text-label-xs text-muted-foreground"
        style={{ gridColumn: 1, gridRow: '1 / -1' }}
      >
        {t.time}
      </div>
      {days.map((day, index) => (
        <DayHead key={day.date} day={day} column={index + 2} calendar={calendar} inWeek={inWeek} />
      ))}
      <LaneItems
        days={days}
        entries={entries}
        limit={HEAD_LANES}
        row={2}
        column={2}
        drag={inWeek}
        joined={inWeek}
        events={(day) => day.events.filter(isBanner)}
      />
    </div>
  );
}
