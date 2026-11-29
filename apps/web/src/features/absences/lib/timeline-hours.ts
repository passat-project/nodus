/**
 * Рабочее окно дневного масштаба (#1097): отсутствие «с 15:00 до 17:00» надо
 * на что-то положить. Сутки не рисуем — ночью никто не работает; окно 08:00–
 * 20:00 одно на всех, пока нет рабочих графиков сотрудников (#1099).
 */
export const DAY_START_HOUR = 8;
export const DAY_END_HOUR = 20;
export const DAY_HOURS = DAY_END_HOUR - DAY_START_HOUR;

/** Часы от начала окна (дробные) для времени `HH:MM`; вне окна — край. */
export function hourOf(time: string): number {
  const [hours = '0', minutes = '0'] = time.split(':');
  const value = Number(hours) + Number(minutes) / 60 - DAY_START_HOUR;
  return Math.min(DAY_HOURS, Math.max(0, value));
}

/** Часы окна для шапки и сетки: 08, 09, … 19. */
export const DAY_HOUR_LABELS = Array.from(
  { length: DAY_HOURS },
  (_, index) => DAY_START_HOUR + index,
);
