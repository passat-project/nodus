import { cn } from '@nodus/ui/lib/utils';

import { HEADER_DAY_HEIGHT, HEADER_HEIGHT, HEADER_MONTH_HEIGHT } from './timeline-geometry.js';
import { DAY_HOURS, DAY_HOUR_LABELS } from './timeline-hours.js';
import type { Timeline } from './timeline-scale.js';

/** Сокращённые названия дней недели (воскресенье = 0). */
const WEEKDAY = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];

/**
 * Шапка временной шкалы таймлайна (#1097, #470) — строгая таблица:
 * границы сверху и снизу, вертикальные линии между ячейками, подписи по центру.
 * - `day` — часы рабочего окна 08:00–20:00;
 * - `week` — дни с сокращённым днём недели;
 * - `month` — числа дней;
 * - `year` — месяцы во всю высоту шапки.
 */
export function TimelineHeader({
  timeline,
  today,
  currentHour = null,
}: {
  timeline: Timeline;
  today: string;
  /** Текущий час (0..23) — подсвечивается в шапке масштаба «День», если открыт сегодня. */
  currentHour?: number | null;
}) {
  const { scale } = timeline;
  const dayWidth = 100 / timeline.dayCount;
  const showMonths = scale === 'year';
  const showDays = scale !== 'year';
  const isTodayDay = scale === 'day' && timeline.days[0]?.date === today;
  return (
    <div
      className="flex flex-col border-y border-border bg-card"
      style={{ height: HEADER_HEIGHT }}
      aria-hidden
    >
      {showMonths ? (
        <div
          className={cn('flex', showDays && 'border-b border-border')}
          style={{ height: showDays ? HEADER_MONTH_HEIGHT : HEADER_HEIGHT }}
        >
          {timeline.months.map((month) => (
            <div
              key={month.key}
              style={{ width: `${(month.span / timeline.dayCount) * 100}%` }}
              className={cn(
                'flex min-w-0 items-center justify-center border-l border-border px-1 first:border-l-0',
                month.key === today.slice(0, 7)
                  ? 'bg-primary/10 text-xs font-semibold text-primary'
                  : 'text-xs font-medium text-secondary-foreground',
              )}
            >
              <span className="truncate">{scale === 'year' ? month.shortLabel : month.label}</span>
            </div>
          ))}
        </div>
      ) : null}
      {showDays ? (
        <div className="flex" style={{ height: showMonths ? HEADER_DAY_HEIGHT : HEADER_HEIGHT }}>
          {scale === 'day'
            ? DAY_HOUR_LABELS.map((hour) => {
                const activeHour = isTodayDay && currentHour === hour;
                return (
                  <div
                    key={hour}
                    style={{ width: `${100 / DAY_HOURS}%` }}
                    className={cn(
                      'flex min-w-0 items-center justify-center border-l border-border font-mono text-label-sm tabular-nums first:border-l-0',
                      activeHour
                        ? 'bg-primary/10 font-semibold text-primary'
                        : 'text-muted-foreground',
                    )}
                  >
                    {String(hour).padStart(2, '0')}
                  </div>
                );
              })
            : timeline.days.map((day) => (
                <div
                  key={day.date}
                  title={day.calendarNote ?? undefined}
                  style={{ width: `${dayWidth}%` }}
                  className={cn(
                    'flex min-w-0 flex-col items-center justify-center border-l border-border font-mono text-label-sm leading-tight tabular-nums first:border-l-0',
                    day.weekend && 'bg-danger/[0.06]',
                    day.workdayOverride && 'bg-primary/[0.07]',
                    day.date === today
                      ? 'bg-primary/10 font-semibold text-primary'
                      : day.weekend
                        ? 'text-danger'
                        : day.workdayOverride
                          ? 'font-medium text-primary'
                          : 'text-muted-foreground',
                  )}
                >
                  {scale === 'month' ? (
                    day.day
                  ) : (
                    <>
                      <span className="text-[0.9em] opacity-70">{WEEKDAY[day.weekday]}</span>
                      <span>{day.day}</span>
                    </>
                  )}
                </div>
              ))}
        </div>
      ) : null}
    </div>
  );
}
