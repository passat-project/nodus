import { DAY_END_HOUR, DAY_HOURS, DAY_START_HOUR } from './timeline-hours.js';
import { dayIndexOf, type Timeline } from './timeline-scale.js';

/**
 * Фон области шкалы таймлайна (#1097, #470) — единый слой на высоту всех строк:
 * сетка ячеек, выходные, границы месяцев и подсветка текущей колонки.
 */
export function TimelineBackdrop({
  timeline,
  today,
  currentHour = null,
}: {
  timeline: Timeline;
  today: string;
  /** Текущий час (0..23) для подсветки колонки в масштабе «День». */
  currentHour?: number | null;
}) {
  const { scale, dayCount } = timeline;
  const dayWidth = 100 / dayCount;
  const todayIndex = dayIndexOf(timeline, today);
  const todayVisible = todayIndex >= 0 && todayIndex < dayCount;
  if (scale === 'day') {
    const weekend = timeline.days[0]?.weekend ?? false;
    const hourVisible =
      todayVisible &&
      currentHour !== null &&
      currentHour >= DAY_START_HOUR &&
      currentHour < DAY_END_HOUR;
    return (
      <div className="pointer-events-none absolute inset-0" aria-hidden>
        {weekend ? <div className="absolute inset-0 bg-foreground/[0.03]" /> : null}
        {hourVisible ? (
          <div
            data-today-line
            className="absolute inset-y-0 bg-primary/[0.07]"
            style={{
              left: `${((currentHour - DAY_START_HOUR) / DAY_HOURS) * 100}%`,
              width: `${100 / DAY_HOURS}%`,
            }}
          />
        ) : null}
        {Array.from({ length: DAY_HOURS - 1 }, (_, index) => index + 1).map((hour) => (
          <div
            key={hour}
            className="absolute inset-y-0 w-px bg-border"
            style={{ left: `${(hour / DAY_HOURS) * 100}%` }}
          />
        ))}
      </div>
    );
  }
  const lineIndices =
    scale === 'month' || scale === 'week'
      ? timeline.days.filter((day) => day.index > 0).map((day) => day.index)
      : timeline.months.filter((month) => month.startIndex > 0).map((month) => month.startIndex);
  const currentMonth =
    scale === 'year'
      ? (timeline.months.find((month) => month.key === today.slice(0, 7)) ?? null)
      : null;
  return (
    <div className="pointer-events-none absolute inset-0" aria-hidden>
      {scale !== 'year'
        ? timeline.days
            .filter((day) => day.weekend)
            .map((day) => (
              <div
                key={day.date}
                className="absolute inset-y-0 bg-foreground/[0.03]"
                style={{ left: `${day.index * dayWidth}%`, width: `${dayWidth}%` }}
              />
            ))
        : null}
      {lineIndices.map((index) => (
        <div
          key={index}
          className="absolute inset-y-0 w-px bg-border"
          style={{ left: `${index * dayWidth}%` }}
        />
      ))}
      {scale === 'year' ? (
        currentMonth ? (
          <div
            data-today-line
            className="absolute inset-y-0 bg-primary/[0.05]"
            style={{
              left: `${currentMonth.startIndex * dayWidth}%`,
              width: `${currentMonth.span * dayWidth}%`,
            }}
          />
        ) : null
      ) : todayVisible ? (
        <div
          data-today-line
          className="absolute inset-y-0 rounded-[2px] bg-primary/[0.07]"
          style={{ left: `${todayIndex * dayWidth}%`, width: `${dayWidth}%` }}
        />
      ) : null}
    </div>
  );
}
