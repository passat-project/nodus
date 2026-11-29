import { dayIndexOf, type Timeline } from '../lib/timeline-scale.js';

/**
 * Фон области шкалы (#1097) — ОДИН слой на всю высоту графика: выходные,
 * границы месяцев и линия «сегодня». Не ячейками в каждой строке: при 170
 * сотрудниках и годе это десятки тысяч узлов; строки несут только полосы.
 */
export function TimelineBackdrop({ timeline, today }: { timeline: Timeline; today: string }) {
  const dayWidth = 100 / timeline.dayCount;
  const todayIndex = dayIndexOf(timeline, today);
  const todayVisible = todayIndex >= 0 && todayIndex < timeline.dayCount;
  return (
    <div className="pointer-events-none absolute inset-0" aria-hidden>
      {timeline.days
        .filter((day) => day.weekend)
        .map((day) => (
          <div
            key={day.date}
            className="absolute inset-y-0 bg-foreground/[0.03]"
            style={{ left: `${day.index * dayWidth}%`, width: `${dayWidth}%` }}
          />
        ))}
      {timeline.months.slice(1).map((month) => (
        <div
          key={month.key}
          className="absolute inset-y-0 w-px bg-border"
          style={{ left: `${month.startIndex * dayWidth}%` }}
        />
      ))}
      {todayVisible ? (
        <div
          data-today-line
          className="absolute inset-y-0 w-px bg-primary/50"
          style={{ left: `${(todayIndex + 0.5) * dayWidth}%` }}
        />
      ) : null}
    </div>
  );
}
