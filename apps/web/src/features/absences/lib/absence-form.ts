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
}

/** Причина приводит форму к допустимому виду: «по графику» бывает только
 *  планируемая причина, открытый период — только там, где он разрешён. */
export function withType(form: AbsenceFormState, type: AbsenceType): AbsenceFormState {
  const meta = ABSENCE_TYPES[type];
  return {
    ...form,
    type,
    status: meta.plannable ? form.status : 'confirmed',
    openEnd: meta.openEnded ? form.openEnd : false,
    vacationAdjust: null,
  };
}

export function initialAbsenceForm(prefill: AbsenceFormPrefill, today: string): AbsenceFormState {
  const startDate = prefill.startDate ?? today;
  const base: AbsenceFormState = {
    userId: prefill.userId ?? null,
    type: 'vacation',
    status: prefill.status ?? 'confirmed',
    startDate,
    endDate: prefill.endDate ?? startDate,
    startTime: '',
    endTime: '',
    openEnd: false,
    substituteId: null,
    comment: '',
    vacationAdjust: null,
  };
  return withType(base, prefill.type ?? 'vacation');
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

const TIME_ISSUES = {
  time_pair: ui.absences.errorTimePair,
  time_range: ui.absences.errorTimeRange,
  time_multi_day: ui.absences.errorTimeMultiDay,
} as const;

const PERIOD_ISSUES = {
  end_before_start: ui.absences.errorEndBeforeStart,
  too_long: ui.absences.errorTooLong,
  open_end_not_allowed: ui.absences.errorOpenEnd,
  status_not_allowed: ui.absences.errorStatus,
} as const;

/**
 * Почему форму нельзя сохранить (строка для окна) или `null`. Те же правила,
 * что проверит сервер (`checkAbsencePeriod`, один открытый период на
 * сотрудника): окно закрывается сразу после «Сохранить», поэтому отказ
 * должен быть виден ДО отправки.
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
  if (timeIssue) return TIME_ISSUES[timeIssue];
  if (form.substituteId && form.substituteId === form.userId) {
    return ui.absences.errorSubstituteSame;
  }
  const openConflict =
    form.openEnd &&
    existing.some(
      (item) => item.userId === form.userId && item.endDate === null && item.id !== editingId,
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

/**
 * Больничный, который вносят, ложится на трудовой отпуск сотрудника (ст. 171
 * ТК РБ: отпуск продлевается или переносится). Возвращает первый такой
 * отпуск — окно спрашивает, что с ним сделать. Только при создании.
 */
export function sickVacationOverlap(
  form: AbsenceFormState,
  existing: readonly Absence[],
  editingId: string | null,
): SickVacationOverlap | null {
  if (form.type !== 'sick' || editingId !== null || !form.userId) return null;
  const sick = { startDate: form.startDate, endDate: endOf(form) };
  if (sick.endDate !== null && sick.endDate < sick.startDate) return null;
  let found: SickVacationOverlap | null = null;
  for (const vacation of existing) {
    if (vacation.type !== 'vacation' || vacation.userId !== form.userId) continue;
    if (vacation.endDate === null) continue;
    const days = absenceOverlapDays(sick, vacation.startDate, vacation.endDate);
    if (days === 0) continue;
    const canCut = planVacationAdjust('cut', sick, [vacation]).length > 0;
    if (!found) found = { vacation, days, canCut, others: 0, canAdjust: vacation.canEdit };
    else found.others += 1;
  }
  return found;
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
  if (!overlap) return 'none';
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
  return {
    userId: form.userId ?? '',
    type: form.type,
    status: form.status,
    startDate: form.startDate,
    endDate: endOf(form),
    startTime: form.startTime || null,
    endTime: form.endTime || null,
    ...(comment ? { comment } : {}),
    ...(form.substituteId ? { substituteId: form.substituteId } : {}),
    ...(adjust !== 'none' ? { vacationAdjust: adjust } : {}),
  };
}

/** Только изменённые поля; `null` — менять нечего (запрос не нужен). */
export function toUpdatePatch(form: AbsenceFormState, original: Absence): UpdateAbsenceBody | null {
  const patch: UpdateAbsenceBody = {};
  if (form.type !== original.type) patch.type = form.type;
  if (form.status !== original.status) patch.status = form.status;
  if (form.startDate !== original.startDate) patch.startDate = form.startDate;
  if (endOf(form) !== original.endDate) patch.endDate = endOf(form);
  const startTime = form.startTime || null;
  const endTime = form.endTime || null;
  if (startTime !== (original.startTime ?? null)) patch.startTime = startTime;
  if (endTime !== (original.endTime ?? null)) patch.endTime = endTime;
  const comment = form.comment.trim() || null;
  if (comment !== original.comment) patch.comment = comment;
  if (form.substituteId !== (original.substitute?.id ?? null)) {
    patch.substituteId = form.substituteId;
  }
  return Object.keys(patch).length > 0 ? patch : null;
}
