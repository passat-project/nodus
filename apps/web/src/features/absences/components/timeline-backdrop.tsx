import { DAY_HOURS } from '../lib/timeline-hours.js';
import { dayIndexOf, type Timeline } from '../lib/timeline-scale.js';

/**
 * Фон области шкалы (#1097) — ОДИН слой на всю высоту графика: сетка ячеек,
 * выходные, границы месяцев и линия «сегодня». Не ячейками в каждой строке:
 * при 170 сотрудниках это десятки тысяч узлов; строки несут только полосы.
 *
 * Ячейки — по масштабу: месяц — каждый день (в него целятся протяжкой),
 * квартал — недели (день 7px, линии через день были бы шумом), год — месяцы.
 * Выходные подсвечиваются в месяце и квартале; в годе две седьмых площади
 * затемнены — это шум, а не информация.
 */
export function TimelineBackdrop({ timeline, today }: { timeline: Timeline; today: string }) {
  const { scale, dayCount } = timeline;
  const dayWidth = 100 / dayCount;
  const todayIndex = dayIndexOf(timeline, today);
  const todayVisible = todayIndex >= 0 && todayIndex < dayCount;
  // День — часовая сетка рабочего окна, остальные масштабы — дни и месяцы.
  if (scale === 'day') {
    return (
      <div className="pointer-events-none absolute inset-0" aria-hidden>
        {Array.from({ length: DAY_HOURS }, (_, index) => index + 1).map((hour) => (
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
      {todayVisible ? (
        <div
          data-today-line
          className="absolute inset-y-0 rounded-[2px] bg-primary/[0.07]"
          style={{ left: `${todayIndex * dayWidth}%`, width: `${dayWidth}%` }}
        />
      ) : null}
    </div>
  );
}
