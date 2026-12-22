/**
 * Часовой пояс компании (#437, #55): чистые функции даты по поясу компании
 * без внешних зависимостей и I/O — общая грамматика для фронта, моков и
 * сервера (исключение patterns.md: «дата не раньше сегодня» обязана
 * совпадать на границе суток байт-в-байт).
 */

/** Часовой пояс компании по умолчанию (Минск, без перехода на летнее время). */
export const DEFAULT_COMPANY_TIMEZONE = 'Europe/Minsk';

/** Извлекает части календарной даты (год, месяц, день) в заданном часовом поясе. */
function companyDateParts(
  at: Date,
  timeZone: string,
): { year: string; month: string; day: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(at);
  const pick = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? '';
  return {
    year: pick('year').padStart(4, '0'),
    month: pick('month').padStart(2, '0'),
    day: pick('day').padStart(2, '0'),
  };
}

/**
 * Текущая календарная дата по поясу компании в формате `YYYY-MM-DD`.
 * Пример: 2026-11-17T22:30:00Z → `2026-11-18` в `Europe/Minsk` (UTC+3).
 */
export function companyDate(at: Date, timeZone: string = DEFAULT_COMPANY_TIMEZONE): string {
  const { year, month, day } = companyDateParts(at, timeZone);
  return `${year}-${month}-${day}`;
}

/** Приводит строковое значение даты (`YYYY-MM-DD`) или даты-времени (ISO 8601)
 *  к календарному дню `YYYY-MM-DD` в поясе компании; невалидное значение — `null`. */
export function isoValueToCompanyDay(
  value: string,
  timeZone: string = DEFAULT_COMPANY_TIMEZONE,
): string | null {
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return companyDate(parsed, timeZone);
}

/**
 * Возвращает количество минут от начала суток (0..1439) в часовом поясе компании.
 * При некорректном идентификаторе IANA безопасно откатывается на `DEFAULT_COMPANY_TIMEZONE`.
 */
export function companyMinutesOfDay(
  at: Date = new Date(),
  timeZone: string = DEFAULT_COMPANY_TIMEZONE,
): number {
  const resolveParts = (tz: string): Intl.DateTimeFormatPart[] =>
    new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(at);

  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = resolveParts(timeZone);
  } catch {
    parts = resolveParts(DEFAULT_COMPANY_TIMEZONE);
  }
  const hour = Number(parts.find((part) => part.type === 'hour')?.value ?? 0) % 24;
  const minute = Number(parts.find((part) => part.type === 'minute')?.value ?? 0) % 60;
  return hour * 60 + minute;
}

/**
 * Проверяет, лежит ли дата/дата-время строго раньше «сегодня компании» (#437).
 * Невалидные строки возвращают `false` (формат проверяют отдельные схемы).
 */
export function isDateBeforeCompanyToday(
  value: string,
  now: Date = new Date(),
  timeZone: string = DEFAULT_COMPANY_TIMEZONE,
): boolean {
  const day = isoValueToCompanyDay(value, timeZone);
  if (day === null) return false;
  return day < companyDate(now, timeZone);
}
