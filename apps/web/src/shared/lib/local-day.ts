/**
 * Локальные календарные границы (#782): «день» пользователя — по поясу
 * браузера/ОС, а не UTC. UTC-нарезка (`iso.slice(0, 10)`) в Минске (UTC+3)
 * относила сообщения 00:00–03:00 к предыдущему дню: после 03:00 ночное
 * сообщение показывалось как «Вчера».
 */

/** Порядковый номер локального дня (UTC-конструктор — стабильный счётчик
 *  без DST-скачков: каждая локальная дата уникальна). */
export function localDayNumber(date: Date): number {
  return Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000);
}

/** Локальный день ISO-момента как `YYYY-MM-DD` — для фильтров по дате,
 *  чтобы 00:30 местного не попадало во вчерашний UTC-день; `null` — битая
 *  дата. */
export function localIsoDay(value: Date | string): string | null {
  const date = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return null;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Разница локальных календарных дней: 0 — сегодня, 1 — вчера, −1 — завтра. */
export function localDayDiff(iso: string, now: Date = new Date()): number {
  return localDayNumber(now) - localDayNumber(new Date(iso));
}
