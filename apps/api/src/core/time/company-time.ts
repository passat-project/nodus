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

/** Части даты в поясе компании: Intl без внешних зависимостей. */
function companyParts(at: Date, timeZone: string): { year: number; month: string; day: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(at);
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

/** Дата и время по поясу компании человеком: «5 декабря, 17:00» — строки
 *  уведомлений о сроке (тот же вид, что чип срока в карточке): вечерние сроки
 *  не съезжают на день, а смена времени в пределах дня видна. */
export function companyDateTimeRu(at: Date, timeZone: string = companyTimeZone()): string {
  const date = new Intl.DateTimeFormat('ru-RU', {
    timeZone,
    day: 'numeric',
    month: 'long',
  }).format(at);
  const time = new Intl.DateTimeFormat('ru-RU', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(at);
  return `${date}, ${time}`;
}

/** Конец дня `YYYY-MM-DD` в поясе компании как ISO-момент (#463): срок-дата
 *  (срок письма) становится сроком задачи «до конца этого дня по Минску», а
 *  не полуночью UTC. Смещение пояса берётся на сам день (Intl). */
export function companyDayEnd(date: string, timeZone: string = companyTimeZone()): string {
  const utcEnd = Date.parse(`${date}T23:59:59.999Z`);
  const offsetMs = zoneOffsetMs(new Date(utcEnd), timeZone);
  return new Date(utcEnd - offsetMs).toISOString();
}

/** Смещение пояса от UTC в момент `at`, мс (Минск: +3 ч). */
function zoneOffsetMs(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(at);
  const n = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value ?? 0);
  const asUtc = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}
