import type { UpdateAbsenceBody } from '@nodus/contracts';

import { applyDrag, type DragEdge } from './drag-math.js';

/**
 * Рабочее окно дневного масштаба (#1097): отсутствие «с 15:00 до 17:00» надо
 * на что-то положить. Сутки не рисуем — ночью никто не работает; окно 08:00–
 * 20:00 одно на всех, пока нет рабочих графиков сотрудников (#1099).
 */
export const DAY_START_HOUR = 8;
export const DAY_END_HOUR = 20;
export const DAY_HOURS = DAY_END_HOUR - DAY_START_HOUR;
/** Шаг выбора и перетаскивания времени в представлении «День», минут. */
export const DAY_STEP_MINUTES = 30;
/** Число 30-минутных слотов в рабочем окне 08:00–20:00. */
export const DAY_SLOTS = (DAY_HOURS * 60) / DAY_STEP_MINUTES;

const WINDOW_START_MIN = DAY_START_HOUR * 60;
const WINDOW_END_MIN = DAY_END_HOUR * 60;

/** Часы от начала окна (дробные) для времени `HH:MM`; вне окна — край. */
export function hourOf(time: string): number {
  const [hours = '0', minutes = '0'] = time.split(':');
  const value = Number(hours) + Number(minutes) / 60 - DAY_START_HOUR;
  return Math.min(DAY_HOURS, Math.max(0, value));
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
  absence: { startTime: string | null; endTime: string | null },
  edge: DragEdge,
  deltaSlots: number,
): { startTime: string; endTime: string } {
  const baseStart = absence.startTime ? timeToMinutes(absence.startTime) : WINDOW_START_MIN;
  const baseEnd = absence.endTime ? timeToMinutes(absence.endTime) : WINDOW_END_MIN;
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

/** Итоговый период и PATCH-дельта после перетаскивания или растяжения полосы (#1171). */
export interface DragCommitResult {
  next: {
    startDate: string;
    endDate: string | null;
    startTime?: string | null;
    endTime?: string | null;
  };
  patch: UpdateAbsenceBody;
}

/**
 * Рассчитывает итоговый период и PATCH-дельту по завершении жеста на полосе.
 * В масштабе «День» (`unit === 'slot'`) двигает время однодневной записи; если
 * цельнодневная запись (`startTime/endTime === null`) после зажатия осталась
 * полным окном 08:00–20:00 — возвращает `null` без фиктивного диалога.
 * В дневных масштабах (`unit === 'day'`) растяжение однодневной записи со
 * временем в многодневную или открытую автоматически сбрасывает время в `null`.
 */
export function buildDragCommit(
  absence: {
    startDate: string;
    endDate: string | null;
    startTime: string | null;
    endTime: string | null;
  },
  edge: DragEdge,
  delta: number,
  unit: 'day' | 'slot' = 'day',
): DragCommitResult | null {
  if (unit === 'slot') {
    if (absence.endDate !== absence.startDate) return null;
    const time = applyTimeDrag(absence, edge, delta);
    if (time.startTime === absence.startTime && time.endTime === absence.endTime) return null;
    // Цельнодневную полосу пытались сдвинуть целиком или расширить за края окна 08:00–20:00 —
    // реального сужения не произошло, диалог смены не нужен.
    if (
      absence.startTime === null &&
      absence.endTime === null &&
      time.startTime === slotToTime(0) &&
      time.endTime === slotToTime(DAY_SLOTS)
    ) {
      return null;
    }
    return {
      next: {
        startDate: absence.startDate,
        endDate: absence.endDate,
        startTime: time.startTime,
        endTime: time.endTime,
      },
      patch: { startTime: time.startTime, endTime: time.endTime },
    };
  }
  const next = applyDrag(absence, edge, delta);
  const hasTime = Boolean(absence.startTime || absence.endTime);
  const becameMultiOrOpen = next.endDate === null || next.startDate !== next.endDate;
  const patch: UpdateAbsenceBody = {
    ...(next.startDate !== absence.startDate ? { startDate: next.startDate } : {}),
    ...(next.endDate !== absence.endDate ? { endDate: next.endDate } : {}),
    // Растяжение однодневного частичного отсутствия в многодневное сбрасывает время.
    ...(hasTime && becameMultiOrOpen ? { startTime: null, endTime: null } : {}),
  };
  if (Object.keys(patch).length === 0) return null;
  return { next, patch };
}

/** Часы окна для шапки и сетки: 08, 09, … 19. */
export const DAY_HOUR_LABELS = Array.from(
  { length: DAY_HOURS },
  (_, index) => DAY_START_HOUR + index,
);
