/**
 * Часовой пояс компании (#55, F7): границы года и дата регистрации считаются
 * по Минску, а не по UTC сервера. 31.12 23:30 UTC — это уже 1 января в
 * Минске: номер должен уйти в новый год, а «дата регистрации» — быть 01.01.
 *
 * Функции чистые: пояс передаётся аргументом (тесты не зависят от env),
 * умолчание берётся из `COMPANY_TIMEZONE` (валидируется схемой окружения).
 */

/** Пояс компании по умолчанию (Беларусь, без перехода на летнее время). */
export const DEFAULT_COMPANY_TIMEZONE = 'Europe/Minsk';

/** Пояс компании из окружения; пустая строка шаблона = умолчание. */
export function companyTimeZone(source: NodeJS.ProcessEnv = process.env): string {
  return source.COMPANY_TIMEZONE?.trim() || DEFAULT_COMPANY_TIMEZONE;
}

/** Ограниченный кэш `Intl.DateTimeFormat('en-CA', ...)` по часовому поясу (убирает ~20× оверхед в горячих циклах BI). */
const DATE_PARTS_FORMATTERS = new Map<string, Intl.DateTimeFormat>();
const MAX_FORMATTER_CACHE = 32;

function getDatePartsFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = DATE_PARTS_FORMATTERS.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    if (DATE_PARTS_FORMATTERS.size >= MAX_FORMATTER_CACHE) {
      const oldest = DATE_PARTS_FORMATTERS.keys().next().value;
      if (oldest !== undefined) DATE_PARTS_FORMATTERS.delete(oldest);
    }
    DATE_PARTS_FORMATTERS.set(timeZone, fmt);
  }
  return fmt;
}

/** Части даты в поясе компании: кэшированный Intl без внешних зависимостей. */
function companyParts(at: Date, timeZone: string): { year: number; month: string; day: string } {
  const parts = getDatePartsFormatter(timeZone).formatToParts(at);
  const pick = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? '';
  return { year: Number(pick('year')), month: pick('month'), day: pick('day') };
}

/** Год по поясу компании — ось счётчика номеров. */
export function companyYear(at: Date, timeZone: string = companyTimeZone()): number {
  return companyParts(at, timeZone).year;
}

/** Месяц по поясу компании (1–12) — период «в каждом месяце» у серий (#630). */
export function companyMonth(at: Date, timeZone: string = companyTimeZone()): number {
  return Number(companyParts(at, timeZone).month);
}

/** День месяца по поясу компании (1–31) — период «каждый день» у серий (#630). */
export function companyDay(at: Date, timeZone: string = companyTimeZone()): number {
  return Number(companyParts(at, timeZone).day);
}

/** Дата по поясу компании в формате YYYY-MM-DD (дата регистрации письма). */
export function companyDate(at: Date, timeZone: string = companyTimeZone()): string {
  const { year, month, day } = companyParts(at, timeZone);
  return `${String(year).padStart(4, '0')}-${month}-${day}`;
}

/** Минуты суток в поясе компании (0–1439) — окно тишины «Не беспокоить». */
export function companyMinutes(at: Date, timeZone: string = companyTimeZone()): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(at);
  const pick = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((part) => part.type === type)?.value ?? 0);
  // Intl в редких локалях отдаёт «24» за полночь — канонизируем в 0.
  return (pick('hour') % 24) * 60 + pick('minute');
}

/** Дата и время по поясу компании человеком: в текущем году — «5 декабря, 17:00»,
 *  в другом году — «05.12.2027, 17:00» (#2078). Используется в уведомлениях о
 *  сроках и паузе: вечерние сроки не съезжают на день, а на стыке годов год виден. */
export function companyDateTimeRu(
  at: Date,
  timeZone: string = companyTimeZone(),
  now: Date = new Date(),
): string {
  const time = new Intl.DateTimeFormat('ru-RU', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(at);
  if (companyYear(at, timeZone) !== companyYear(now, timeZone)) {
    const dateWithYear = new Intl.DateTimeFormat('ru-RU', {
      timeZone,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    }).format(at);
    return `${dateWithYear}, ${time}`;
  }
  const date = new Intl.DateTimeFormat('ru-RU', {
    timeZone,
    day: 'numeric',
    month: 'long',
  }).format(at);
  return `${date}, ${time}`;
}

/**
 * Полная дата и время по поясу компании с годом («22 декабря 2026 г., 17:00»):
 * используется в системных письмах со сроком действия ссылки (#991, Л2 C3),
 * чтобы 7-дневные приглашения на стыке декабря и января не теряли год.
 */
export function companyDateTimeWithYearRu(at: Date, timeZone: string = companyTimeZone()): string {
  const date = new Intl.DateTimeFormat('ru-RU', {
    timeZone,
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(at);
  const time = new Intl.DateTimeFormat('ru-RU', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(at);
  return `${date}, ${time}`;
}

/** Смещение часового пояса в миллисекундах для конкретного момента `at`. */
function timeZoneOffsetMs(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(at);
  const num = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((part) => part.type === type)?.value ?? 0);
  const asUtc = Date.UTC(
    num('year'),
    num('month') - 1,
    num('day'),
    num('hour') % 24,
    num('minute'),
    num('second'),
  );
  // Округляем вход до секунды, чтобы миллисекунды не сдвигали разницу.
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** Конец дня `YYYY-MM-DD` в поясе компании как ISO-момент (#463): срок-дата
 *  (срок письма) становится сроком задачи «до конца этого дня по Минску», а
 *  не полуночью UTC. Смещение пояса берётся на сам день (Intl). */
export function companyDayEnd(date: string, timeZone: string = companyTimeZone()): string {
  const utcEnd = Date.parse(`${date}T23:59:59.999Z`);
  const offsetMs = timeZoneOffsetMs(new Date(utcEnd), timeZone);
  return new Date(utcEnd - offsetMs).toISOString();
}

/** UTC-момент локальной полуночи `YYYY-MM-DD 00:00:00.000` в указанном поясе
 *  (два прохода уточняют границу перевода часов для поясов с DST). */
function companyMidnight(date: string, timeZone: string): Date {
  const [year = 0, month = 1, day = 1] = date.split('-').map(Number);
  const guess = Date.UTC(year, month - 1, day, 0, 0, 0, 0);
  const first = guess - timeZoneOffsetMs(new Date(guess), timeZone);
  return new Date(guess - timeZoneOffsetMs(new Date(first), timeZone));
}

/** Границы диапазона календарных дней `[fromDate 00:00:00.000, toDate 23:59:59.999]`
 *  по часовому поясу компании: события 00:00–03:00 по Минску остаются в своём дне. */
export function companyDayBounds(
  fromDate: string,
  toDate: string,
  timeZone: string = companyTimeZone(),
): { from: Date; to: Date } {
  const [year = 0, month = 1, day = 1] = toDate.split('-').map(Number);
  const nextDay = new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
  return {
    from: companyMidnight(fromDate, timeZone),
    to: new Date(companyMidnight(nextDay, timeZone).getTime() - 1),
  };
}
