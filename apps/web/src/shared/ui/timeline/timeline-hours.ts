import type { DragEdge } from './drag-math.js';

/** Начало рабочего окна дневного масштаба (08:00). */
export const DAY_START_HOUR = 8;
/** Конец рабочего окна дневного масштаба (20:00). */
export const DAY_END_HOUR = 20;
/** Длительность рабочего окна в часах (12 ч). */
export const DAY_HOURS = DAY_END_HOUR - DAY_START_HOUR;
/** Начало стандартного рабочего дня: с него начинается период, выбранный целыми днями. */
export const WORK_START_TIME = '09:00';
/** Конец стандартного рабочего дня: им заканчивается период, выбранный целыми днями. */
export const WORK_END_TIME = '18:00';
/** Шаг выбора и перетаскивания времени в представлении «День», минут. */
export const DAY_STEP_MINUTES = 30;
/** Число 30-минутных слотов в рабочем окне 08:00–20:00. */
export const DAY_SLOTS = (DAY_HOURS * 60) / DAY_STEP_MINUTES;

/** Начало рабочего окна в минутах от полуночи. */
const WINDOW_START_MIN = DAY_START_HOUR * 60;
/** Конец рабочего окна в минутах от полуночи. */
const WINDOW_END_MIN = DAY_END_HOUR * 60;

/** Сырое положение времени `HH:MM` относительно начала рабочего окна 08:00 (без клампа). */
export function rawHourOf(time: string): number {
  const [hours = '0', minutes = '0'] = time.split(':');
  return Number(hours) + Number(minutes) / 60 - DAY_START_HOUR;
}

/** Часы от начала окна (дробные) для времени `HH:MM`; вне окна — край. */
export function hourOf(time: string): number {
  return Math.min(DAY_HOURS, Math.max(0, rawHourOf(time)));
}

/** Минуты от полуночи для `HH:MM`. */
export function timeToMinutes(time: string): number {
  const [hours = '0', minutes = '0'] = time.split(':');
  return Number(hours) * 60 + Number(minutes);
}

/** Форматирование минут от полуночи в `HH:MM`. */
export function minutesToTime(totalMinutes: number): string {
  const clamped = Math.min(23 * 60 + 59, Math.max(0, Math.round(totalMinutes)));
  const hours = String(Math.floor(clamped / 60)).padStart(2, '0');
  const minutes = String(clamped % 60).padStart(2, '0');
  return `${hours}:${minutes}`;
}

/** Время границы 30-минутного слота в рабочем окне (`0` → `08:00`, `24` → `20:00`). */
export function slotToTime(slot: number): string {
  const clamped = Math.min(DAY_SLOTS, Math.max(0, slot));
  return minutesToTime(WINDOW_START_MIN + clamped * DAY_STEP_MINUTES);
}

/**
 * Итоговые границы времени после перетаскивания или растяжения полосы в
 * представлении «День» на `deltaSlots` 30-минутных слотов (в пределах 08:00–20:00).
 * Если запись была «на весь день», базой считается окно 08:00–20:00.
 */
export function applyTimeDrag(
  period: { startTime: string | null; endTime: string | null },
  edge: DragEdge,
  deltaSlots: number,
): { startTime: string; endTime: string } {
  const baseStart = period.startTime ? timeToMinutes(period.startTime) : WINDOW_START_MIN;
  const baseEnd = period.endTime ? timeToMinutes(period.endTime) : WINDOW_END_MIN;
  const deltaMin = deltaSlots * DAY_STEP_MINUTES;
  const minBound = Math.min(WINDOW_START_MIN, baseStart);
  const maxBound = Math.max(WINDOW_END_MIN, baseEnd);
  if (edge === 'start') {
    const start = Math.min(baseEnd - DAY_STEP_MINUTES, Math.max(minBound, baseStart + deltaMin));
    return { startTime: minutesToTime(start), endTime: minutesToTime(baseEnd) };
  }
  if (edge === 'end') {
    const end = Math.max(baseStart + DAY_STEP_MINUTES, Math.min(maxBound, baseEnd + deltaMin));
    return { startTime: minutesToTime(baseStart), endTime: minutesToTime(end) };
  }
  const duration = Math.max(DAY_STEP_MINUTES, baseEnd - baseStart);
  const start = Math.min(maxBound - duration, Math.max(minBound, baseStart + deltaMin));
  return { startTime: minutesToTime(start), endTime: minutesToTime(start + duration) };
}

/** Часы рабочего окна для шапки и сетки: 08, 09, … 19. */
export const DAY_HOUR_LABELS = Array.from(
  { length: DAY_HOURS },
  (_, index) => DAY_START_HOUR + index,
);
