import { calendarDayCount, calendarDayNumber, shiftCalendarDate, ui } from '@nodus/contracts';

/** Масштаб таймлайна: период целиком вписан в ширину экрана. */
export type TimelineScale = 'day' | 'week' | 'month' | 'year';

/** Описание одного дня на временной шкале таймлайна. */
export interface TimelineDay {
  date: string;
  index: number;
  /** Число месяца. */
  day: number;
  /** День недели: 0 — воскресенье, 1 — понедельник. */
  weekday: number;
  /** Суббота или воскресенье. */
  weekend: boolean;
}

/** Описание месяца и его диапазона колонок на шкале таймлайна. */
export interface TimelineMonth {
  key: string;
  /** Полное название: «Декабрь». */
  label: string;
  /** Короткое название: «дек» (для годового масштаба). */
  shortLabel: string;
  startIndex: number;
  span: number;
}

/** Построенная временная шкала выбранного масштаба и периода. */
export interface Timeline {
  scale: TimelineScale;
  from: string;
  to: string;
  dayCount: number;
  days: TimelineDay[];
  months: TimelineMonth[];
}

/** Дополнение числа ведущим нулём до двух знаков. */
const pad = (value: number): string => String(value).padStart(2, '0');
/** Сборка календарной даты `YYYY-MM-DD`. */
const iso = (year: number, month: number, day: number): string =>
  `${year}-${pad(month)}-${pad(day)}`;
/** Извлечение года и месяца из строки `YYYY-MM-DD`. */
const parts = (date: string): { year: number; month: number } => ({
  year: Number(date.slice(0, 4)),
  month: Number(date.slice(5, 7)),
});
/** Последнее число месяца (UTC — без сдвига поясом и DST). */
const lastDay = (year: number, month: number): number =>
  new Date(Date.UTC(year, month, 0)).getUTCDate();

/** Границы периода, в который попадает опорная дата `anchor`. */
export function periodOf(scale: TimelineScale, anchor: string): { from: string; to: string } {
  const { year, month } = parts(anchor);
  if (scale === 'day') return { from: anchor, to: anchor };
  if (scale === 'week') {
    // Неделя — с понедельника по воскресенье (производственный календарь).
    const weekday = new Date(`${anchor}T00:00:00.000Z`).getUTCDay();
    const from = shiftCalendarDate(anchor, -((weekday + 6) % 7));
    return { from, to: shiftCalendarDate(from, 6) };
  }
  if (scale === 'year') return { from: iso(year, 1, 1), to: iso(year, 12, 31) };
  return { from: iso(year, month, 1), to: iso(year, month, lastDay(year, month)) };
}

/** Опорная дата соседнего периода: шаг — день, неделя, месяц или год. */
export function shiftPeriod(scale: TimelineScale, anchor: string, direction: -1 | 1): string {
  if (scale === 'day') return shiftCalendarDate(anchor, direction);
  if (scale === 'week') return shiftCalendarDate(anchor, direction * 7);
  const { year, month } = parts(anchor);
  const step = scale === 'year' ? 12 : 1;
  const index = year * 12 + (month - 1) + direction * step;
  return iso(Math.floor(index / 12), (index % 12) + 1, 1);
}

/** Название месяца с заглавной буквы: «Декабрь». */
export function monthName(year: number, month: number): string {
  const name = new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString('ru-RU', {
    month: 'long',
    timeZone: 'UTC',
  });
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** Короткое название месяца: «дек» (без точки). */
export function monthShortName(year: number, month: number): string {
  return new Date(Date.UTC(year, month - 1, 1))
    .toLocaleDateString('ru-RU', { month: 'short', timeZone: 'UTC' })
    .replace('.', '');
}

/** Подпись периода в шапке: «Декабрь 2026», «30 ноября – 6 декабря 2026», «2026». */
export function periodLabel(scale: TimelineScale, anchor: string): string {
  const { year, month } = parts(anchor);
  if (scale === 'day') {
    return new Date(`${anchor}T00:00:00.000Z`).toLocaleDateString('ru-RU', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
  }
  if (scale === 'week') {
    const { from, to } = periodOf('week', anchor);
    const fromParts = parts(from);
    const toParts = parts(to);
    const sameYear = fromParts.year === toParts.year;
    const sameMonth = sameYear && fromParts.month === toParts.month;
    const format = (date: string, withMonth: boolean) =>
      new Date(`${date}T00:00:00.000Z`).toLocaleDateString('ru-RU', {
        day: 'numeric',
        ...(withMonth ? { month: 'long' } : {}),
        timeZone: 'UTC',
      });
    const left = sameYear ? format(from, !sameMonth) : `${format(from, true)} ${fromParts.year}`;
    const right = `${format(to, true)} ${toParts.year}`;
    return ui.common.weekRange(left, right);
  }
  if (scale === 'year') return String(year);
  return `${monthName(year, month)} ${year}`;
}

/** Шкала периода: дни по порядку и месяцы с их положением на шкале. */
export function buildTimeline(scale: TimelineScale, anchor: string): Timeline {
  const { from, to } = periodOf(scale, anchor);
  const dayCount = calendarDayCount(from, to);
  const days: TimelineDay[] = [];
  const months: TimelineMonth[] = [];
  for (let index = 0; index < dayCount; index += 1) {
    const date = shiftCalendarDate(from, index);
    const weekday = new Date(`${date}T00:00:00.000Z`).getUTCDay();
    days.push({
      date,
      index,
      day: Number(date.slice(8, 10)),
      weekday,
      weekend: weekday === 0 || weekday === 6,
    });
    const key = date.slice(0, 7);
    const current = months[months.length - 1];
    if (current && current.key === key) current.span += 1;
    else
      months.push({
        key,
        label: monthName(parts(date).year, parts(date).month),
        shortLabel: monthShortName(parts(date).year, parts(date).month),
        startIndex: index,
        span: 1,
      });
  }
  return { scale, from, to, dayCount, days, months };
}

/** Положение даты на шкале в днях от начала (может выходить за края). */
export function dayIndexOf(timeline: Timeline, date: string): number {
  return calendarDayNumber(date) - calendarDayNumber(timeline.from);
}
