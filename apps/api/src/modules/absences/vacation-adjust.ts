import { absenceOverlapDays, shiftAbsenceDate, type VacationAdjust } from '@nodus/contracts';

/** Новая дата окончания отпуска, сдвинутого вместе с больничным. */
export interface VacationShift {
  id: string;
  endDate: string;
}

interface Period {
  startDate: string;
  endDate: string | null;
}

interface Vacation {
  id: string;
  startDate: string;
  endDate: string | null;
}

/**
 * Что сделать с трудовыми отпусками, на которые лёг больничный (ст. 171 ТК
 * РБ). Чистая функция: сервис передаёт отпуска сотрудника, задевающие период
 * болезни, и применяет результат в той же транзакции.
 *
 * - `extend` — отпуск продлевается на число дней болезни внутри него: со дня
 *   после отпуска, а если болезнь закончилась позже отпуска — со дня после
 *   болезни. Нужна дата окончания больничного.
 * - `cut` — отпуск, начавшийся раньше болезни, заканчивается накануне её
 *   первого дня (остаток переносят отдельной записью); отпуск, который ещё
 *   не начался, не трогается — его переносят целиком.
 */
export function planVacationAdjust(
  mode: VacationAdjust,
  sick: Period,
  vacations: readonly Vacation[],
): VacationShift[] {
  if (mode === 'none') return [];
  const shifts: VacationShift[] = [];
  for (const vacation of vacations) {
    if (vacation.endDate === null) continue;
    if (mode === 'cut') {
      if (vacation.startDate < sick.startDate && vacation.endDate >= sick.startDate) {
        shifts.push({ id: vacation.id, endDate: shiftAbsenceDate(sick.startDate, -1) });
      }
      continue;
    }
    if (sick.endDate === null) continue;
    const overlap = absenceOverlapDays(sick, vacation.startDate, vacation.endDate);
    if (overlap === 0) continue;
    const base = sick.endDate > vacation.endDate ? sick.endDate : vacation.endDate;
    shifts.push({ id: vacation.id, endDate: shiftAbsenceDate(base, overlap) });
  }
  return shifts;
}
