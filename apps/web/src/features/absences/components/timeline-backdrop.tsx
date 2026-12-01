import { DAY_HOURS } from '../lib/timeline-hours.js';
import { dayIndexOf, type Timeline } from '../lib/timeline-scale.js';

/**
 * Фон области шкалы (#1097) — ОДИН слой на всю высоту графика: сетка ячеек,
 * выходные, границы месяцев и линия «сегодня». Не ячейками в каждой строке:
 * при 170 сотрудниках это десятки тысяч узлов; строки несут только полосы.
 *
 * Ячейки — по масштабу: день — часы рабочего окна (11 внутренних линий),
 * неделя и месяц — каждый день, год — месяцы. Выходные подсвечиваются в дне,
 * неделе и месяце; в годе две седьмых площади затемнены — это шум.
 */
export function TimelineBackdrop({ timeline, today }: { timeline: Timeline; today: string }) {
  const { scale, dayCount } = timeline;
  const dayWidth = 100 / dayCount;
  const todayIndex = dayIndexOf(timeline, today);
  const todayVisible = todayIndex >= 0 && todayIndex < dayCount;
  // День — часовая сетка рабочего окна (11 внутренних разделителей, без линии на 100%).
  if (scale === 'day') {
    const weekend = timeline.days[0]?.weekend ?? false;
    return (
      <div className="pointer-events-none absolute inset-0" aria-hidden>
        {weekend ? <div className="absolute inset-0 bg-foreground/[0.03]" /> : null}
        {todayVisible ? (
          <div data-today-line className="absolute inset-0 bg-primary/[0.05]" />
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
          // В масштабе «Год» подсвечиваем колонку текущего месяца целиком,
          // а не 2-пиксельную ниточку одного дня (#1171).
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
