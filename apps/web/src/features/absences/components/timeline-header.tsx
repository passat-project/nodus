import { cn } from '@nodus/ui/lib/utils';

import { HEADER_DAY_HEIGHT, HEADER_HEIGHT, HEADER_MONTH_HEIGHT } from '../lib/timeline-geometry.js';
import { DAY_HOURS, DAY_HOUR_LABELS } from '../lib/timeline-hours.js';
import type { Timeline } from '../lib/timeline-scale.js';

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
export function TimelineHeader({
  timeline,
  today,
  currentHour = null,
}: {
  timeline: Timeline;
  today: string;
  /** Текущий час (0..23) — подсвечивается в шапке масштаба «День», если открыт сегодня (#1171). */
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
