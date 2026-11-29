import { absenceOverlapDays, type AbsenceStatus, type AbsenceType } from '@nodus/contracts';

/** Дни трудового отпуска сотрудника за год: по графику и оформленные. */
export interface VacationDays {
  /** Всего в графике на год: запланированные и оформленные. */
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

/**
 * Счётчик режима «График отпусков» (ст. 168 ТК РБ): календарные дни
 * трудового отпуска, попадающие в год. Отпуск, переходящий через Новый год,
 * делится между годами; остальные причины в счёт не идут.
 */
export function vacationDays(absences: readonly VacationLike[], year: number): VacationDays {
  const from = `${year}-01-01`;
  const to = `${year}-12-31`;
  let planned = 0;
  let used = 0;
  for (const absence of absences) {
    if (absence.type !== 'vacation') continue;
    const days = absenceOverlapDays(absence, from, to);
    planned += days;
    if (absence.status === 'confirmed') used += days;
  }
  return { planned, used };
}
