import {
  calendarDayCount,
  calendarDayNumber,
  formatWorkCalendarDayLabel,
  resolveWorkCalendarDay,
  shiftCalendarDate,
  ui,
  type WorkCalendarMap,
} from '@nodus/contracts';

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
  /** Выходной день с учётом производственного календаря (сб/вс без переноса + праздники). */
  weekend: boolean;
  /** Перенесённая рабочая суббота/воскресенье. */
  workdayOverride?: boolean;
  /** Подпись праздника или переноса для тултипа шапки таймлайна. */
  calendarNote?: string | null;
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

/** Кэшированные форматы дат ru-RU в UTC (избегают сотен повторных аллокаций `toLocaleDateString`). */
const monthLongFmt = new Intl.DateTimeFormat('ru-RU', { month: 'long', timeZone: 'UTC' });
const monthShortFmt = new Intl.DateTimeFormat('ru-RU', { month: 'short', timeZone: 'UTC' });
const longDateFmt = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

/** Название месяца с заглавной буквы: «Декабрь». */
export function monthName(year: number, month: number): string {
  const name = monthLongFmt.format(new Date(Date.UTC(year, month - 1, 1)));
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** Короткое название месяца: «дек» (без точки). */
export function monthShortName(year: number, month: number): string {
  return monthShortFmt.format(new Date(Date.UTC(year, month - 1, 1))).replace('.', '');
}

/** Дата словами без «г.»: «10 декабря 2026». */
function longDate(date: string): string {
  return longDateFmt.format(new Date(`${date}T00:00:00.000Z`)).replace(/\s*г\.$/, '');
}

/** Дата цифрами с двузначным годом: «30.11.26». */
const numericDate = (date: string): string =>
  `${date.slice(8, 10)}.${date.slice(5, 7)}.${date.slice(2, 4)}`;

/**
 * Подпись диапазона дат одной короткой строкой: внутри месяца — «7–13 декабря 2026»,
 * на стыке месяцев или лет — цифрами «30.11.26–06.12.26». Тире без пробелов: длинная
 * запись с двумя названиями месяцев не помещалась между стрелками периода и обрезалась,
 * а с пробелами подпись не влезала в строку на телефоне.
 */
export function rangeLabel(from: string, to: string): string {
  if (from === to) return longDate(from);
  if (from.slice(0, 7) !== to.slice(0, 7))
    return ui.common.dayRange(numericDate(from), numericDate(to));
  return ui.common.dayRange(Number(from.slice(8, 10)), longDate(to));
}

/** Подпись периода в шапке: «10 декабря 2026», «7–13 декабря 2026», «Декабрь 2026», «2026». */
export function periodLabel(scale: TimelineScale, anchor: string): string {
  const { year, month } = parts(anchor);
  if (scale === 'day') return longDate(anchor);
  if (scale === 'week') {
    const { from, to } = periodOf('week', anchor);
    return rangeLabel(from, to);
  }
  if (scale === 'year') return String(year);
  return `${monthName(year, month)} ${year}`;
}

/**
 * Самые широкие подписи масштаба в году опорной даты. По ним резервируется место между
 * стрелками периода: кнопки не сдвигаются при листании, а подпись никогда не обрезается.
 */
export function periodLabelSamples(scale: TimelineScale, anchor: string): string[] {
  const { year } = parts(anchor);
  if (scale === 'year') return [String(year)];
  const months = Array.from({ length: 12 }, (_, index) => index + 1);
  if (scale === 'month') return months.map((month) => `${monthName(year, month)} ${year}`);
  if (scale === 'day') return months.map((month) => longDate(iso(year, month, 28)));
  return [
    ...months.map((month) => rangeLabel(iso(year, month, 20), iso(year, month, 26))),
    rangeLabel(iso(year, 11, 30), iso(year, 12, 6)),
  ];
}

/** Шкала периода: дни по порядку и месяцы с их положением на шкале. */
export function buildTimeline(
  scale: TimelineScale,
  anchor: string,
  workCalendar?: WorkCalendarMap,
): Timeline {
  const { from, to } = periodOf(scale, anchor);
  const dayCount = calendarDayCount(from, to);
  const days: TimelineDay[] = [];
  const months: TimelineMonth[] = [];
  for (let index = 0; index < dayCount; index += 1) {
    const date = shiftCalendarDate(from, index);
    const weekday = new Date(`${date}T00:00:00.000Z`).getUTCDay();
    const resolved = resolveWorkCalendarDay(date, workCalendar);
    days.push({
      date,
      index,
      day: Number(date.slice(8, 10)),
      weekday,
      weekend: resolved.isDayOff,
      workdayOverride: resolved.isWorkdayOverride,
      calendarNote: formatWorkCalendarDayLabel(resolved.override),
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
