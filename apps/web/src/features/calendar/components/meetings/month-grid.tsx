import { Plus } from 'lucide-react';
import { calendarDayCount, ui } from '@nodus/contracts';
import { CountBadge } from '@nodus/ui/components/count-badge';
import { cn } from '@nodus/ui/lib/utils';

import { periodLabel } from '../../../../shared/ui/timeline/timeline-scale.js';
import { eventLabel, type CalendarControls, type CalendarDay } from '../../lib/meeting-calendar.js';
import { workdaysInterval } from '../../lib/meeting-layout.js';
import { MeetingChangeDialog } from '../planner/meeting-change-dialog.js';
import { DayAgenda } from './day-agenda.js';
import { useMonthGesture } from './use-month-gesture.js';

export function MonthGrid({ days, calendar }: { days: CalendarDay[]; calendar: CalendarControls }) {
  const gesture = useMonthGesture(({ from, to }) =>
    calendar.create(from, workdaysInterval(from, to)),
  );
  const { range } = gesture;
  return (
    <>
      {gesture.change ? (
        <MeetingChangeDialog change={gesture.change} onClose={gesture.clear} />
      ) : null}
      <div
        className="min-h-0 flex-1 overflow-auto border-t border-border"
        data-meeting-month
        onClickCapture={(e) => {
          if (gesture.consumeClick()) {
            e.preventDefault();
            e.stopPropagation();
          }
        }}
      >
        <div
          className={cn(
            'grid min-h-full grid-cols-7 md:min-w-[710px]',
            range && 'select-none',
            gesture.moving && 'cursor-grabbing',
          )}
          style={{
            gridTemplateRows: `2rem repeat(${days.length / 7}, minmax(min(7rem, 16vw), 1fr))`,
          }}
        >
          {ui.common.weekdaysShort.map((day) => (
            <div
              key={day}
              className="sticky top-0 z-10 flex items-center justify-center border-b border-border bg-card text-label font-medium text-muted-foreground"
            >
              {day}
            </div>
          ))}
          {days.map((day, i) => {
            const today = calendar.today === day.date;
            const outside = calendar.anchor.slice(0, 7) !== day.date.slice(0, 7);
            const label = periodLabel('day', day.date);
            const count = day.events.length + day.deadlines.length + day.birthdays.length;
            const picked = !!range && range.from <= day.date && day.date <= range.to;
            return (
              <div
                key={day.date}
                data-month-day={day.date}
                onPointerEnter={() => gesture.enter(day.date)}
                className={cn(
                  'group/day relative min-w-0 border-b border-border/70',
                  i % 7 !== 6 && 'border-r',
                  day.weekend && 'bg-muted/35',
                  today && 'bg-primary/[0.035]',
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
                    className={cn('absolute inset-0', !range && 'hover:bg-accent/25')}
                    aria-label={ui.calendar.meetings.newAt(label)}
                    onPointerDown={(e) => gesture.start(e, day.date)}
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
                  <div className="relative">
                    <DayAgenda
                      day={day}
                      month
                      moving={gesture.moving}
                      drag={(e, item) => gesture.start(e, day.date, item)}
                    />
                  </div>
                  {picked && range ? (
                    <div
                      data-month-picked
                      className={cn(
                        'pointer-events-none absolute inset-0 z-10 border-y border-primary bg-primary/15',
                        (day.date === range.from || i % 7 === 0) && 'rounded-l-md border-l',
                        (day.date === range.to || i % 7 === 6) && 'rounded-r-md border-r',
                      )}
                    >
                      {day.date === gesture.head ? (
                        <span className="absolute top-1 right-1 max-w-[calc(100%-0.4rem)] truncate rounded-md bg-primary px-1.5 text-xs tabular-nums text-primary-foreground">
                          {gesture.moving
                            ? eventLabel(gesture.moving)
                            : ui.calendar.meetings.days(calendarDayCount(range.from, range.to))}
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}
