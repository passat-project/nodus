import { cn } from '@nodus/ui/lib/utils';

import { HEADER_DAY_HEIGHT, HEADER_HEIGHT, HEADER_MONTH_HEIGHT } from '../lib/timeline-geometry.js';
import { weekSpans, type Timeline } from '../lib/timeline-scale.js';

const WEEKDAY = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];

/**
 * Шапка шкалы графика (#1097) — строгая таблица: границы сверху и снизу,
 * вертикальные линии между ячейками, подписи по центру своей колонки.
 *
 * Нарезка по масштабу (сверка с flair HR и mtime: в квартале колонки остаются
 * ДНЯМИ, а шапка показывает месяцы и номера недель):
 * - день и неделя — дни с днём недели;
 * - месяц — числа дней;
 * - квартал — месяцы сверху, номера недель (понедельники) снизу;
 * - год — месяцы во всю высоту шапки, без пустой нижней половины.
 */
export function TimelineHeader({ timeline, today }: { timeline: Timeline; today: string }) {
  const { scale } = timeline;
  const dayWidth = 100 / timeline.dayCount;
  const showMonths = scale === 'quarter' || scale === 'year';
  const showDays = scale !== 'year';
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
          {scale === 'quarter'
            ? weekSpans(timeline).map((week) => (
                // Квартал: ячейка = неделя, как и линии в теле графика.
                <div
                  key={week.startIndex}
                  style={{ width: `${(week.span / timeline.dayCount) * 100}%` }}
                  className="flex min-w-0 items-center justify-center border-l border-border font-mono text-label-sm text-muted-foreground tabular-nums first:border-l-0"
                >
                  {week.label}
                </div>
              ))
            : timeline.days.map((day) => (
                <div
                  key={day.date}
                  style={{ width: `${dayWidth}%` }}
                  className={cn(
                    'flex min-w-0 flex-col items-center justify-center border-l border-border font-mono text-label-sm leading-tight tabular-nums first:border-l-0',
                    day.weekend && 'bg-foreground/[0.04]',
                    day.date === today
                      ? 'bg-primary/10 font-semibold text-primary'
                      : day.weekend
                        ? 'text-muted-foreground/70'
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
