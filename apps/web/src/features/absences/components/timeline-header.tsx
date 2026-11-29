import { cn } from '@nodus/ui/lib/utils';

import { HEADER_DAY_HEIGHT, HEADER_HEIGHT, HEADER_MONTH_HEIGHT } from '../lib/timeline-geometry.js';
import { weekSpans, type Timeline } from '../lib/timeline-scale.js';

/**
 * Шапка шкалы графика (#1097) — строгая таблица: сверху и снизу границы,
 * между ячейками вертикальные линии, числа по центру своей колонки. Месяц —
 * одна строка дней (название месяца уже стоит в листалке периода, второй раз
 * его не пишем); квартал — месяцы и под ними дни; год — только месяцы,
 * подпись по центру своей полосы. Выходные и сегодняшний день подсвечены тем
 * же тоном, что и в сетке: шапка и строки читаются как одна таблица.
 */
export function TimelineHeader({ timeline, today }: { timeline: Timeline; today: string }) {
  const { scale } = timeline;
  const dayWidth = 100 / timeline.dayCount;
  const showMonths = scale !== 'month';
  const showDays = scale !== 'year';
  return (
    <div
      className="flex flex-col border-y border-border bg-card"
      style={{ height: HEADER_HEIGHT }}
      aria-hidden
    >
      {showMonths ? (
        <div className="flex border-b border-border" style={{ height: HEADER_MONTH_HEIGHT }}>
          {timeline.months.map((month) => (
            <div
              key={month.key}
              style={{ width: `${(month.span / timeline.dayCount) * 100}%` }}
              className={cn(
                'flex min-w-0 items-center justify-center border-l border-border px-1 first:border-l-0',
                month.key === today.slice(0, 7)
                  ? 'text-xs font-semibold text-primary'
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
          {scale === 'month'
            ? timeline.days.map((day) => (
                <div
                  key={day.date}
                  style={{ width: `${dayWidth}%` }}
                  className={cn(
                    'flex min-w-0 items-center justify-center border-l border-border font-mono text-label-sm tabular-nums first:border-l-0',
                    day.weekend && 'bg-foreground/[0.04]',
                    day.date === today
                      ? 'bg-primary/10 font-semibold text-primary'
                      : day.weekend
                        ? 'text-muted-foreground/70'
                        : 'text-muted-foreground',
                  )}
                >
                  {day.day}
                </div>
              ))
            : weekSpans(timeline).map((week) => (
                // Квартал: ячейка = неделя — та же нарезка, что линии в теле.
                <div
                  key={week.startIndex}
                  style={{ width: `${(week.span / timeline.dayCount) * 100}%` }}
                  className="flex min-w-0 items-center justify-center border-l border-border font-mono text-label-sm text-muted-foreground tabular-nums first:border-l-0"
                >
                  {week.label}
                </div>
              ))}
        </div>
      ) : null}
    </div>
  );
}
