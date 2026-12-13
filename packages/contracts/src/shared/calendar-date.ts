/** Миллисекунд в одних календарных сутках (UTC, без сдвигов DST). */
const MS_PER_DAY = 86_400_000;

/**
 * Номер календарного дня `YYYY-MM-DD` (UTC-счётчик без DST-скачков).
 * Используется в таймлайнах отсутствий и бронирований ресурсов (#470, #1097).
 */
export function calendarDayNumber(date: string): number {
  return Math.round(Date.parse(`${date}T00:00:00.000Z`) / MS_PER_DAY);
}

/** Календарный день `YYYY-MM-DD` по номеру — обратная к `calendarDayNumber`. */
export function calendarDateOf(dayNumber: number): string {
  return new Date(dayNumber * MS_PER_DAY).toISOString().slice(0, 10);
}

/** Сдвиг календарной даты `YYYY-MM-DD` на `days` дней. */
export function shiftCalendarDate(date: string, days: number): string {
  return calendarDateOf(calendarDayNumber(date) + days);
}

/** Календарных дней в периоде включительно; открытый период считается до `until`. */
export function calendarDayCount(
  startDate: string,
  endDate: string | null,
  until?: string,
): number {
  const end = endDate ?? until ?? startDate;
  return Math.max(0, calendarDayNumber(end) - calendarDayNumber(startDate) + 1);
}
