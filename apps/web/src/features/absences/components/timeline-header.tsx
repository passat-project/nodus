import { cn } from '@nodus/ui/lib/utils';

import { HEADER_DAY_HEIGHT, HEADER_HEIGHT, HEADER_MONTH_HEIGHT } from '../lib/timeline-geometry.js';
import type { Timeline } from '../lib/timeline-scale.js';

/**
 * Шапка шкалы графика (#1097): месяцы и под ними дни. Период целиком вписан
 * в ширину: день занимает равную долю. В масштабе «Год» числа дней не
 * помещаются — строка месяцев занимает всю высоту шапки (высота постоянна:
 * смена масштаба не двигает строки). Выходные и сегодняшний день отмечены
 * тоном; оси — моно-цифры (канон типографики: данные).
 */
export function TimelineHeader({ timeline, today }: { timeline: Timeline; today: string }) {
  const showDays = timeline.scale !== 'year';
  // Квартал: дней в колонке ~7px — числа по понедельникам (иначе цифры
  // слипаются в сплошную строку).
  const numbered = (day: { weekday: number }) => timeline.scale === 'month' || day.weekday === 1;
  return (
    <div className="border-b border-border" style={{ height: HEADER_HEIGHT }} aria-hidden>
      <div className="flex" style={{ height: showDays ? HEADER_MONTH_HEIGHT : HEADER_HEIGHT }}>
        {timeline.months.map((month) => (
          <div
            key={month.key}
            style={{ width: `${(month.span / timeline.dayCount) * 100}%` }}
            className={cn(
              'flex min-w-0 items-center border-l border-border px-2 text-xs font-medium text-secondary-foreground first:border-l-0',
              month.key === today.slice(0, 7) && 'text-primary',
            )}
          >
            <span className="truncate">
              {timeline.scale === 'year' ? month.shortLabel : month.label}
            </span>
          </div>
        ))}
      </div>
      {showDays ? (
        <div className="flex" style={{ height: HEADER_DAY_HEIGHT }}>
          {timeline.days.map((day) => (
            <div
              key={day.date}
              style={{ width: `${100 / timeline.dayCount}%` }}
              className={cn(
                'flex min-w-0 items-center justify-center font-mono text-label-sm tabular-nums',
                day.weekend ? 'text-muted-foreground/60' : 'text-muted-foreground',
                day.date === today && 'font-semibold text-primary',
              )}
            >
              {numbered(day) ? day.day : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
