import { companyDate, DEFAULT_COMPANY_TIMEZONE } from '../time/company-time.js';
import type { RelativeDateValue } from './filter-query.schemas.js';

/**
 * Вычисление относительных интервалов дат и границ суток в часовом поясе компании (#1319).
 * Общая чистая логика для веба, моков MSW и SQL/eval движков API:
 * интервал всегда полуоткрытый `[fromUtc, toUtc)`, недели по ISO 8601 (Пн–Вс).
 */

/** Вычисленный полуоткрытый диапазон календарных дней и UTC-моментов. */
export interface ResolvedDateRange {
  /** Первый включительный день диапазона (`YYYY-MM-DD`). */
  fromDay: string;
  /** Последний включительный день диапазона (`YYYY-MM-DD`). */
  toDay: string;
  /** Начало первого дня `fromDay 00:00:00` в поясе компании (как UTC `Date`). */
  fromUtc: Date;
  /** Начало следующего дня `(toDay + 1d) 00:00:00` в поясе компании (эксклюзивная верхняя граница). */
  toUtc: Date;
}

/** Прибавляет `deltaDays` календарных дней к дате `YYYY-MM-DD` (чистая григорианская арифметика). */
export function addCalendarDays(isoDay: string, deltaDays: number): string {
  const [y, m, d] = isoDay.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + deltaDays));
  const yy = String(dt.getUTCFullYear()).padStart(4, '0');
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/** День недели по ISO 8601 для `YYYY-MM-DD`: `1` = понедельник … `7` = воскресенье. */
function isoWeekday(isoDay: string): number {
  const [y, m, d] = isoDay.split('-').map(Number);
  const dow = new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
  return dow === 0 ? 7 : dow;
}

/** Первый и последний день календарного месяца со сдвигом `monthOffset` (`0` = текущий, `-1` = прошлый). */
function monthBounds(isoDay: string, monthOffset: number): { fromDay: string; toDay: string } {
  const [y, m] = isoDay.split('-').map(Number);
  const first = new Date(Date.UTC(y!, m! - 1 + monthOffset, 1));
  const last = new Date(Date.UTC(y!, m! + monthOffset, 0));
  const fmt = (dt: Date): string =>
    `${String(dt.getUTCFullYear()).padStart(4, '0')}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
  return { fromDay: fmt(first), toDay: fmt(last) };
}

/**
 * Вычисляет UTC-момент локальной полуночи `YYYY-MM-DD 00:00:00` в заданном часовом поясе IANA.
 * Работает точно для любых поясов (включая DST и `Europe/Minsk` UTC+3) без сторонних библиотек.
 */
export function startOfCompanyDayUtc(
  isoDay: string,
  timeZone: string = DEFAULT_COMPANY_TIMEZONE,
): Date {
  const [y, m, d] = isoDay.split('-').map(Number);
  const utcGuess = Date.UTC(y!, m! - 1, d!, 0, 0, 0);
  const offset1 = tzOffsetMinutes(new Date(utcGuess), timeZone);
  const adjusted = utcGuess - offset1 * 60_000;
  // Повторная проверка на случай перехода на летнее/зимнее время в точке полуночи.
  const offset2 = tzOffsetMinutes(new Date(adjusted), timeZone);
  return new Date(utcGuess - offset2 * 60_000);
}

/** Кэш форматтеров `Intl.DateTimeFormat` по часовому поясу (избегаем создания на каждой записи Контура Б). */
const tzFormatterCache = new Map<string, Intl.DateTimeFormat>();

/** Возвращает кэшированный `Intl.DateTimeFormat` для заданного часового пояса. */
function getTzFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = tzFormatterCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    tzFormatterCache.set(timeZone, fmt);
  }
  return fmt;
}

/** Смещение часового пояса в минутах относительно UTC (`+180` для `Europe/Minsk`). */
function tzOffsetMinutes(instant: Date, timeZone: string): number {
  const parts = getTzFormatter(timeZone).formatToParts(instant);
  const num = (t: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((p) => p.type === t)?.value ?? '0');
  const asUtc = Date.UTC(
    num('year'),
    num('month') - 1,
    num('day'),
    num('hour'),
    num('minute'),
    num('second'),
  );
  return Math.round((asUtc - instant.getTime()) / 60_000);
}

/** Переводит включительный диапазон дней `[fromDay, toDay]` в полуоткрытый UTC-интервал `[fromUtc, toUtc)`. */
export function companyDayRangeToUtc(
  fromDay: string,
  toDay: string,
  timeZone: string = DEFAULT_COMPANY_TIMEZONE,
): ResolvedDateRange {
  return {
    fromDay,
    toDay,
    fromUtc: startOfCompanyDayUtc(fromDay, timeZone),
    toUtc: startOfCompanyDayUtc(addCalendarDays(toDay, 1), timeZone),
  };
}

/**
 * Разворачивает относительный пресет даты в конкретный полуоткрытый интервал `[fromUtc, toUtc)`
 * в часовом поясе компании:
 * - `last_n_days(14)` → 14 календарных дней включая сегодня: `[today - 13d, today]`;
 * - `next_n_days(7)` → 7 календарных дней начиная с сегодня: `[today, today + 6d]`.
 */
export function resolveRelativeDateRange(
  value: RelativeDateValue,
  now: Date = new Date(),
  timeZone: string = DEFAULT_COMPANY_TIMEZONE,
): ResolvedDateRange {
  const today = companyDate(now, timeZone);
  let fromDay = today;
  let toDay = today;

  switch (value.preset) {
    case 'today':
      break;
    case 'yesterday':
      fromDay = addCalendarDays(today, -1);
      toDay = fromDay;
      break;
    case 'tomorrow':
      fromDay = addCalendarDays(today, 1);
      toDay = fromDay;
      break;
    case 'this_week': {
      const dow = isoWeekday(today);
      fromDay = addCalendarDays(today, -(dow - 1));
      toDay = addCalendarDays(fromDay, 6);
      break;
    }
    case 'last_week': {
      const dow = isoWeekday(today);
      fromDay = addCalendarDays(today, -(dow - 1) - 7);
      toDay = addCalendarDays(fromDay, 6);
      break;
    }
    case 'next_week': {
      const dow = isoWeekday(today);
      fromDay = addCalendarDays(today, -(dow - 1) + 7);
      toDay = addCalendarDays(fromDay, 6);
      break;
    }
    case 'this_month': {
      const b = monthBounds(today, 0);
      fromDay = b.fromDay;
      toDay = b.toDay;
      break;
    }
    case 'last_month': {
      const b = monthBounds(today, -1);
      fromDay = b.fromDay;
      toDay = b.toDay;
      break;
    }
    case 'last_n_days': {
      const n = value.days ?? 1;
      fromDay = addCalendarDays(today, -(n - 1));
      toDay = today;
      break;
    }
    case 'next_n_days': {
      const n = value.days ?? 1;
      fromDay = today;
      toDay = addCalendarDays(today, n - 1);
      break;
    }
  }

  return companyDayRangeToUtc(fromDay, toDay, timeZone);
}
