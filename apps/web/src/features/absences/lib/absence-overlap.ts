import {
  absenceOverlapDays,
  planVacationAdjust,
  type Absence,
  type VacationAdjust,
} from '@nodus/contracts';

import type { AbsenceFormState } from './absence-form.js';

export interface SickVacationOverlap {
  vacation: Absence;
  /** Сколько дней отпуска приходится на болезнь. */
  days: number;
  /** Отпуск уже идёт к началу болезни — его можно закончить накануне. */
  canCut: boolean;
  /** Сколько ЕЩЁ отпусков задето: сервер сдвигает все, окно говорит о первом. */
  others: number;
  /** Отпуск правит этот зритель: чужую кадровую запись сдвинет только кадры. */
  canAdjust: boolean;
}

/** Внутренний поиск пересечений больничного с оформленными трудовыми отпусками (ст. 171 ТК РБ). */
function findConfirmedVacationOverlap(
  userId: string,
  sick: { startDate: string; endDate: string | null },
  existing: readonly Absence[],
  forceCanAdjust: boolean,
): SickVacationOverlap | null {
  if (sick.endDate !== null && sick.endDate < sick.startDate) return null;
  let found: SickVacationOverlap | null = null;
  for (const vacation of existing) {
    if (
      vacation.type !== 'vacation' ||
      vacation.status !== 'confirmed' ||
      vacation.userId !== userId ||
      vacation.endDate === null
    ) {
      continue;
    }
    const days = absenceOverlapDays(sick, vacation.startDate, vacation.endDate);
    if (days === 0) continue;
    const canCut = planVacationAdjust('cut', sick, [vacation]).length > 0;
    if (!found) {
      found = {
        vacation,
        days,
        canCut,
        others: 0,
        canAdjust: forceCanAdjust || vacation.canEdit,
      };
    } else {
      found.others += 1;
    }
  }
  return found;
}

/**
 * Больничный, который вносят сразу как оформленный (`confirmed`), ложится на
 * оформленный трудовой отпуск сотрудника (ст. 171 ТК РБ: продление или перенос).
 * При создании заявки (`planned`) сдвиг отпуска выполняется позже — при одобрении.
 */
export function sickVacationOverlap(
  form: AbsenceFormState,
  existing: readonly Absence[],
  editingId: string | null,
): SickVacationOverlap | null {
  if (form.type !== 'sick' || form.status !== 'confirmed' || editingId !== null || !form.userId) {
    return null;
  }
  const endDate = form.openEnd ? null : form.endDate;
  return findConfirmedVacationOverlap(
    form.userId,
    { startDate: form.startDate, endDate },
    existing,
    false,
  );
}

/**
 * Поиск пересечений с оформленными отпусками при согласовании `planned`-больничного
 * в панели `AbsenceDialogApprovalBar` (Р6, #1485).
 */
export function findSickVacationOverlapForApproval(
  absence: Absence,
  existing: readonly Absence[],
): SickVacationOverlap | null {
  if (absence.type !== 'sick' || absence.status !== 'planned') return null;
  return findConfirmedVacationOverlap(
    absence.userId,
    { startDate: absence.startDate, endDate: absence.endDate },
    existing,
    true,
  );
}

/**
 * Что будет сделано с отпуском под больничным: выбор пользователя, а без него
 * — продлить (когда известен конец болезни) или не трогать. Недоступный
 * вариант (продление без даты окончания, перенос ещё не начатого отпуска)
 * заменяется вариантом по умолчанию — в запрос уходит только выполнимое.
 */
export function effectiveVacationAdjust(
  form: AbsenceFormState,
  overlap: SickVacationOverlap | null,
): VacationAdjust {
  if (!overlap || !overlap.canAdjust) return 'none';
  const fallback: VacationAdjust = form.openEnd ? 'none' : 'extend';
  const chosen = form.vacationAdjust ?? fallback;
  if (chosen === 'extend' && form.openEnd) return 'none';
  if (chosen === 'cut' && !overlap.canCut) return fallback;
  return chosen;
}
