import { absenceDayCount, absenceDayNumber, shiftAbsenceDate, ui } from '@nodus/contracts';

/** Масштаб графика: период целиком вписан в ширину экрана. */
export type TimelineScale = 'day' | 'week' | 'month' | 'quarter' | 'year';

export interface TimelineDay {
  date: string;
  index: number;
  /** Число месяца. */
  day: number;
  /** День недели: 0 — воскресенье, 1 — понедельник. */
  weekday: number;
  /** Суббота или воскресенье (производственный календарь РБ — #445). */
  weekend: boolean;
}

export interface TimelineMonth {
  key: string;
  /** Полное название: «Декабрь» — месяц и квартал. */
  label: string;
  /** Короткое: «дек» — год, где на месяц приходится узкая колонка. */
  shortLabel: string;
  startIndex: number;
  span: number;
}

export interface Timeline {
  scale: TimelineScale;
  from: string;
  to: string;
  dayCount: number;
  days: TimelineDay[];
  months: TimelineMonth[];
}

const pad = (value: number): string => String(value).padStart(2, '0');
const iso = (year: number, month: number, day: number): string =>
  `${year}-${pad(month)}-${pad(day)}`;
const parts = (date: string): { year: number; month: number } => ({
  year: Number(date.slice(0, 4)),
  month: Number(date.slice(5, 7)),
});
/** Последнее число месяца (UTC — без сдвига поясом и DST). */
const lastDay = (year: number, month: number): number =>
  new Date(Date.UTC(year, month, 0)).getUTCDate();

/** Границы периода, в который попадает опорная дата. */
export function periodOf(scale: TimelineScale, anchor: string): { from: string; to: string } {
  const { year, month } = parts(anchor);
  if (scale === 'day') return { from: anchor, to: anchor };
  if (scale === 'week') {
    // Неделя — с понедельника по воскресенье (производственный календарь).
    const weekday = new Date(`${anchor}T00:00:00.000Z`).getUTCDay();
    const from = shiftAbsenceDate(anchor, -((weekday + 6) % 7));
    return { from, to: shiftAbsenceDate(from, 6) };
  }
  if (scale === 'year') return { from: iso(year, 1, 1), to: iso(year, 12, 31) };
  if (scale === 'month') {
    return { from: iso(year, month, 1), to: iso(year, month, lastDay(year, month)) };
  }
  const first = Math.floor((month - 1) / 3) * 3 + 1;
  return { from: iso(year, first, 1), to: iso(year, first + 2, lastDay(year, first + 2)) };
}

/** Опорная дата соседнего периода: шаг — месяц, квартал или год. */
export function shiftPeriod(scale: TimelineScale, anchor: string, direction: -1 | 1): string {
  if (scale === 'day') return shiftAbsenceDate(anchor, direction);
  if (scale === 'week') return shiftAbsenceDate(anchor, direction * 7);
  const { year, month } = parts(anchor);
  const step = scale === 'year' ? 12 : scale === 'quarter' ? 3 : 1;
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

/** Подпись периода в шапке: «Декабрь 2026», «4 квартал 2026», «2026». */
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
    const format = (date: string, withMonth: boolean) =>
      new Date(`${date}T00:00:00.000Z`).toLocaleDateString('ru-RU', {
        day: 'numeric',
        ...(withMonth ? { month: 'long' } : {}),
        timeZone: 'UTC',
      });
    return ui.absences.weekRange(format(from, false), `${format(to, true)} ${year}`);
  }
  if (scale === 'year') return String(year);
  if (scale === 'quarter') return ui.absences.quarter(Math.floor((month - 1) / 3) + 1, year);
  return `${monthName(year, month)} ${year}`;
}

/** Шкала периода: дни по порядку и месяцы с их положением на шкале. */
export function buildTimeline(scale: TimelineScale, anchor: string): Timeline {
  const { from, to } = periodOf(scale, anchor);
  const dayCount = absenceDayCount(from, to);
  const days: TimelineDay[] = [];
  const months: TimelineMonth[] = [];
  for (let index = 0; index < dayCount; index += 1) {
    const date = shiftAbsenceDate(from, index);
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

/** Недели окна (с понедельника): ячейки шапки и линии сетки в квартале —
 *  одна и та же нарезка, иначе шапка делит по дням, а тело по неделям. */
export function weekSpans(
  timeline: Timeline,
): { startIndex: number; span: number; label: number }[] {
  const weeks: { startIndex: number; span: number; label: number }[] = [];
  for (const day of timeline.days) {
    const current = weeks[weeks.length - 1];
    if (!current || day.weekday === 1)
      weeks.push({ startIndex: day.index, span: 1, label: day.day });
    else current.span += 1;
  }
  return weeks;
}

/** Положение даты на шкале в днях от начала (может выходить за края). */
export function dayIndexOf(timeline: Timeline, date: string): number {
  return absenceDayNumber(date) - absenceDayNumber(timeline.from);
}
