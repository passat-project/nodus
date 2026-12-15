import {
  ABSENCE_TYPES,
  ABSENCE_TYPE_ORDER,
  ErrorCode,
  absenceOverlapDays,
  canAddAbsence,
  checkAbsencePeriod,
  checkAbsenceTime,
  errorMessages,
  planVacationAdjust,
  ui,
  type Absence,
  type AbsenceStatus,
  type AbsenceType,
  type AbsenceViewerScope,
  type CreateAbsenceBody,
  type UpdateAbsenceBody,
  type VacationAdjust,
} from '@nodus/contracts';

/** Состояние окна отсутствия. Период хранит обе даты; `openEnd` — «дата
 *  окончания неизвестна» (тогда `endDate` в запрос не идёт). */
export interface AbsenceFormState {
  userId: string | null;
  type: AbsenceType;
  status: AbsenceStatus;
  startDate: string;
  endDate: string;
  /** Время частичного дня (HH:MM); пусто у обоих — весь день. */
  startTime: string;
  endTime: string;
  openEnd: boolean;
  substituteId: string | null;
  comment: string;
  /** Что сделать с отпуском под больничным; `null` — выбор по умолчанию. */
  vacationAdjust: VacationAdjust | null;
}

export interface AbsenceFormPrefill {
  userId?: string | null;
  type?: AbsenceType;
  status?: AbsenceStatus;
  startDate?: string;
  endDate?: string;
  /** Часы частичного дня из протяжки в представлении «День». */
  startTime?: string;
  endTime?: string;
  /** Предзаполнение заместителя и комментария (например, «Подать заново»). */
  substituteId?: string | null;
  comment?: string;
}

/** Рабочий день по умолчанию для однодневного отсутствия (до рабочих графиков #1099). */
export const DEFAULT_WORK_START = '09:00';
export const DEFAULT_WORK_END = '18:00';

/**
 * Причина приводит форму к допустимому виду (#1485):
 * - restricted-причина («Прогул») всегда `confirmed`;
 * - без права создавать оформленные записи (`canCreateConfirmed = false`) статус
 *   всегда `planned` (заявка на согласование);
 * - открытый период разрешён только там, где `meta.openEnded = true`.
 */
export function withType(
  form: AbsenceFormState,
  type: AbsenceType,
  canCreateConfirmed = true,
): AbsenceFormState {
  const meta = ABSENCE_TYPES[type];
  const openEnd = meta.openEnded ? form.openEnd : false;
  const status: AbsenceStatus = meta.restricted
    ? 'confirmed'
    : !canCreateConfirmed
      ? 'planned'
      : form.status === 'rejected'
        ? 'confirmed'
        : form.status;
  return {
    ...form,
    type,
    status,
    openEnd,
    ...(openEnd ? { startTime: '', endTime: '' } : {}),
    vacationAdjust: null,
  };
}

/** Смена даты начала: если начало ушло за конец, конец следует за ним; при переходе
 *  на многодневный или открытый период время частичного дня автоматически очищается. */
export function withStartDate(form: AbsenceFormState, startDate: string): AbsenceFormState {
  const endDate = form.endDate < startDate ? startDate : form.endDate;
  const multiOrOpen = form.openEnd || startDate !== endDate;
  return {
    ...form,
    startDate,
    endDate,
    ...(multiOrOpen ? { startTime: '', endTime: '' } : {}),
  };
}

/** Смена даты окончания: при переходе на многодневный период время очищается. */
export function withEndDate(form: AbsenceFormState, endDate: string): AbsenceFormState {
  const multiOrOpen = form.openEnd || form.startDate !== endDate;
  return {
    ...form,
    endDate,
    ...(multiOrOpen ? { startTime: '', endTime: '' } : {}),
  };
}

/** Включение/выключение открытого периода: открытый период всегда без времени. */
export function withOpenEnd(form: AbsenceFormState, openEnd: boolean): AbsenceFormState {
  return {
    ...form,
    openEnd,
    ...(openEnd ? { startTime: '', endTime: '' } : {}),
  };
}

/**
 * Смена времени в однодневной записи: парная граница берёт дефолт рабочего дня
 * (`09:00`–`18:00`), а возврат к полному рабочему дню (`09:00`–`18:00`) очищает
 * время (весь день). Для многодневного и открытого периода вызов игнорируется.
 */
export function withAbsenceTime(
  form: AbsenceFormState,
  edge: 'start' | 'end',
  time: string,
): AbsenceFormState {
  if (form.openEnd || form.startDate !== form.endDate) return form;
  const startTime = edge === 'start' ? time : form.startTime || DEFAULT_WORK_START;
  const endTime = edge === 'end' ? time : form.endTime || DEFAULT_WORK_END;
  if (startTime === DEFAULT_WORK_START && endTime === DEFAULT_WORK_END) {
    return { ...form, startTime: '', endTime: '' };
  }
  return { ...form, startTime, endTime };
}

export function initialAbsenceForm(
  prefill: AbsenceFormPrefill,
  today: string,
  canCreateConfirmed = true,
): AbsenceFormState {
  const startDate = prefill.startDate ?? today;
  const endDate = prefill.endDate ?? startDate;
  const singleDay = startDate === endDate;
  const hasTime = singleDay && Boolean(prefill.startTime && prefill.endTime);
  const base: AbsenceFormState = {
    userId: prefill.userId ?? null,
    type: 'vacation',
    status: prefill.status ?? (canCreateConfirmed ? 'confirmed' : 'planned'),
    startDate,
    endDate,
    startTime: hasTime ? (prefill.startTime ?? '') : '',
    endTime: hasTime ? (prefill.endTime ?? '') : '',
    openEnd: false,
    substituteId: prefill.substituteId ?? null,
    comment: prefill.comment ?? '',
    vacationAdjust: null,
  };
  return withType(base, prefill.type ?? 'vacation', canCreateConfirmed);
}

export function absenceFormFromRecord(absence: Absence): AbsenceFormState {
  return {
    userId: absence.userId,
    type: absence.type,
    status: absence.status,
    startDate: absence.startDate,
    endDate: absence.endDate ?? absence.startDate,
    startTime: absence.startTime ?? '',
    endTime: absence.endTime ?? '',
    openEnd: absence.endDate === null,
    substituteId: absence.substitute?.id ?? null,
    comment: absence.comment ?? '',
    vacationAdjust: null,
  };
}

const endOf = (form: AbsenceFormState): string | null => (form.openEnd ? null : form.endDate);

/** Причины, которые зритель может поставить этому сотруднику. */
export function allowedAbsenceTypes(
  scope: AbsenceViewerScope,
  userId: string | null,
): AbsenceType[] {
  if (!userId) return [];
  return ABSENCE_TYPE_ORDER.filter((type) => canAddAbsence(scope, userId, type));
}

const PERIOD_ISSUES = {
  end_before_start: ui.absences.errorEndBeforeStart,
  too_long: ui.absences.errorTooLong,
  open_end_not_allowed: ui.absences.errorOpenEnd,
  status_not_allowed: ui.absences.errorStatus,
  time_pair: ui.absences.errorTimePair,
  time_range: ui.absences.errorTimeRange,
  time_multi_day: ui.absences.errorTimeMultiDay,
} as const;

/**
 * Почему форму нельзя сохранить (строка для окна) или `null`. Те же правила,
 * что проверит сервер (`checkAbsencePeriod`, `checkAbsenceTime`, один открытый
 * период на сотрудника): окно закрывается сразу после «Сохранить», поэтому
 * отказ должен быть виден ДО отправки.
 */
export function absenceFormIssue(
  form: AbsenceFormState,
  existing: readonly Absence[],
  editingId: string | null,
): string | null {
  if (!form.userId) return ui.absences.pickEmployee;
  const issue = checkAbsencePeriod({ ...form, endDate: endOf(form) });
  if (issue) return PERIOD_ISSUES[issue];
  const timeIssue = checkAbsenceTime({
    startDate: form.startDate,
    endDate: endOf(form),
    startTime: form.startTime || null,
    endTime: form.endTime || null,
  });
  if (timeIssue) return PERIOD_ISSUES[timeIssue];
  if (form.substituteId && form.substituteId === form.userId) {
    return ui.absences.errorSubstituteSame;
  }
  const openConflict =
    form.openEnd &&
    existing.some(
      (item) =>
        item.userId === form.userId &&
        item.endDate === null &&
        item.status !== 'rejected' &&
        item.id !== editingId,
    );
  return openConflict ? errorMessages[ErrorCode.ABSENCE_OPEN_ENDED_CONFLICT] : null;
}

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
  return findConfirmedVacationOverlap(
    form.userId,
    { startDate: form.startDate, endDate: endOf(form) },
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

export function toCreateBody(
  form: AbsenceFormState,
  overlap: SickVacationOverlap | null,
): CreateAbsenceBody {
  const comment = form.comment.trim();
  const adjust = effectiveVacationAdjust(form, overlap);
  const singleDay = !form.openEnd && form.startDate === form.endDate;
  const writableStatus: 'planned' | 'confirmed' =
    form.status === 'rejected' ? 'planned' : form.status;
  return {
    userId: form.userId ?? '',
    type: form.type,
    status: writableStatus,
    startDate: form.startDate,
    endDate: endOf(form),
    startTime: singleDay && form.startTime ? form.startTime : null,
    endTime: singleDay && form.endTime ? form.endTime : null,
    ...(comment ? { comment } : {}),
    ...(form.substituteId ? { substituteId: form.substituteId } : {}),
    ...(adjust !== 'none' ? { vacationAdjust: adjust } : {}),
  };
}

/** Только изменённые поля; `null` — менять нечего (запрос не нужен). */
export function toUpdatePatch(form: AbsenceFormState, original: Absence): UpdateAbsenceBody | null {
  const patch: UpdateAbsenceBody = {};
  if (form.type !== original.type) patch.type = form.type;
  if (form.status !== original.status && form.status !== 'rejected') {
    patch.status = form.status;
  }
  if (form.startDate !== original.startDate) patch.startDate = form.startDate;
  if (endOf(form) !== original.endDate) patch.endDate = endOf(form);
  const singleDay = !form.openEnd && form.startDate === form.endDate;
  const startTime = singleDay && form.startTime ? form.startTime : null;
  const endTime = singleDay && form.endTime ? form.endTime : null;
  if (startTime !== (original.startTime ?? null)) patch.startTime = startTime;
  if (endTime !== (original.endTime ?? null)) patch.endTime = endTime;
  const comment = form.comment.trim() || null;
  if (comment !== original.comment) patch.comment = comment;
  if (form.substituteId !== (original.substitute?.id ?? null)) {
    patch.substituteId = form.substituteId;
  }
  return Object.keys(patch).length > 0 ? patch : null;
}
