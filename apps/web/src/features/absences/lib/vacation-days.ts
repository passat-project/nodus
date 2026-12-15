import { absenceDayNumber, type AbsenceStatus, type AbsenceType } from '@nodus/contracts';

/** Дни трудового отпуска сотрудника за год: по графику и оформленные. */
export interface VacationDays {
  /** Всего уникальных дней в графике на год: запланированные и оформленные. */
  planned: number;
  /** Из них оформлено. */
  used: number;
}

interface VacationLike {
  type: AbsenceType;
  status: AbsenceStatus;
  startDate: string;
  endDate: string | null;
}

/** Суммарное число уникальных календарных дней в объединении отрезков `[start, end]`. */
function mergedDays(intervals: readonly [number, number][]): number {
  if (intervals.length === 0) return 0;
  const sorted = [...intervals].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let total = 0;
  let [curStart, curEnd] = sorted[0]!;
  for (let i = 1; i < sorted.length; i += 1) {
    const [start, end] = sorted[i]!;
    if (start <= curEnd + 1) {
      if (end > curEnd) curEnd = end;
    } else {
      total += curEnd - curStart + 1;
      curStart = start;
      curEnd = end;
    }
  }
  return total + (curEnd - curStart + 1);
}

/**
 * Счётчик режима «График отпусков» (ст. 168 ТК РБ): уникальные календарные дни
 * трудового отпуска, попадающие в год (пересекающиеся записи не считаются дважды).
 * Отпуск, переходящий через Новый год, делится между годами; остальные причины в счёт не идут.
 */
export function vacationDays(absences: readonly VacationLike[], year: number): VacationDays {
  const yearStart = absenceDayNumber(`${year}-01-01`);
  const yearEnd = absenceDayNumber(`${year}-12-31`);
  const allIntervals: [number, number][] = [];
  const usedIntervals: [number, number][] = [];
  for (const absence of absences) {
    // Отклонённые заявки не учитываются в плане и факте отпускных дней (#1485).
    if (absence.type !== 'vacation' || absence.status === 'rejected') continue;
    const start = Math.max(absenceDayNumber(absence.startDate), yearStart);
    const end = Math.min(
      absence.endDate !== null ? absenceDayNumber(absence.endDate) : yearEnd,
      yearEnd,
    );
    if (start > end) continue;
    const range: [number, number] = [start, end];
    allIntervals.push(range);
    if (absence.status === 'confirmed') usedIntervals.push(range);
  }
  return { planned: mergedDays(allIntervals), used: mergedDays(usedIntervals) };
}
