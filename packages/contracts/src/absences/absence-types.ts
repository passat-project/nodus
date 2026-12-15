import { z } from 'zod';

import type { StageColor } from '../workflows/workflow-primitives.schemas.js';
import {
  calendarDateOf,
  calendarDayCount,
  calendarDayNumber,
  shiftCalendarDate,
} from '../shared/calendar-date.js';

/**
 * Причины отсутствия сотрудника (#1097) — закрытый системный каталог, а не
 * справочник `dictionaries`: причина несёт поведение (значок, приоритет
 * статуса, открытый период, приватность, кто может ставить), которого у
 * элемента справочника нет (ADR-0057). Подписи — `ui.absences.types` (I15).
 * Каталог только расширяется: ключи хранятся в `absences.type`.
 */
export const absenceTypeSchema = z.enum([
  'vacation',
  'sick',
  'business_trip',
  'unpaid',
  'parental',
  'study',
  'social',
  'day_off',
  'parental_day',
  'duty',
  'medical_checkup',
  'absenteeism',
  'other',
]);
export type AbsenceType = z.infer<typeof absenceTypeSchema>;

/**
 * Статус записи отсутствия (#1097, #1485):
 * - `planned` — заявка запланирована / ожидает подтверждения кадровиком (штриховка, не включает значки портала);
 * - `confirmed` — оформлено (сплошная полоса, включает значки, BI и `ABSENCES_READER`);
 * - `rejected` — отклонено кадровиком с обязательной причиной (скрыто с таймлайна, видно в «Заявках» и «Истории»).
 */
export const absenceStatusSchema = z.enum(['planned', 'confirmed', 'rejected']);
export type AbsenceStatus = z.infer<typeof absenceStatusSchema>;

/** Статусы, допустимые во входящих телах `POST /absences` и `PATCH /absences/:id` (#1485):
 *  перевод в `rejected` выполняется строго через `POST /absences/:id/reject` с причиной. */
export const absenceWritableStatusSchema = z.enum(['planned', 'confirmed']);
export type AbsenceWritableStatus = z.infer<typeof absenceWritableStatusSchema>;

/** Причины отсутствий, доступные для планирования/согласования (все, кроме «Прогула», #1485). */
export const plannableAbsenceTypeSchema = z.enum([
  'vacation',
  'sick',
  'business_trip',
  'unpaid',
  'parental',
  'study',
  'social',
  'day_off',
  'parental_day',
  'duty',
  'medical_checkup',
  'other',
]);
export type PlannableAbsenceType = z.infer<typeof plannableAbsenceTypeSchema>;

/** Упорядоченный список причин, участвующих в согласовании и настройках напоминаний (#1485). */
export const PLANNABLE_ABSENCE_TYPES: readonly PlannableAbsenceType[] =
  plannableAbsenceTypeSchema.options;

export interface AbsenceTypeMeta {
  /** Тон полосы и значка (палитра стадий темы «Инструмент»). */
  readonly tone: StageColor;
  /** Обозначение в табеле (ходовые коды РБ; форму табеля утверждает наниматель). */
  readonly code: string | null;
  /** Чем больше — тем главнее при нескольких отсутствиях в один день. */
  readonly priority: number;
  /** Можно внести без даты окончания (болезнь). */
  readonly openEnded: boolean;
  /** Бывает «по графику» (план): только трудовой отпуск (ст. 168 ТК РБ). */
  readonly plannable: boolean;
  /** Сотрудник может поставить себе сам. */
  readonly selfService: boolean;
  /** Причину видят только сам сотрудник и ведущие его отсутствия; остальным — «Другое». */
  readonly restricted: boolean;
}

const meta = (
  tone: StageColor,
  code: string | null,
  priority: number,
  flags: Partial<
    Pick<AbsenceTypeMeta, 'openEnded' | 'plannable' | 'selfService' | 'restricted'>
  > = {},
): AbsenceTypeMeta => ({
  tone,
  code,
  priority,
  openEnded: flags.openEnded ?? false,
  plannable: flags.plannable ?? false,
  selfService: flags.selfService ?? true,
  restricted: flags.restricted ?? false,
});

export const ABSENCE_TYPES: Readonly<Record<AbsenceType, AbsenceTypeMeta>> = {
  vacation: meta('success', 'О', 70, { plannable: true }),
  sick: meta('danger', 'Б', 100, { openEnded: true }),
  business_trip: meta('info', 'К', 90),
  unpaid: meta('orange', 'А', 55),
  parental: meta('pink', 'Р', 80),
  study: meta('violet', 'У', 60),
  social: meta('teal', 'АС', 50),
  day_off: meta('cyan', 'ДВ', 40),
  parental_day: meta('pink', 'ДМ', 42),
  duty: meta('warning', 'Г', 45),
  medical_checkup: meta('cyan', 'Д', 48),
  absenteeism: meta('neutral', 'П', 30, { selfService: false, restricted: true }),
  other: meta('neutral', null, 10),
};

/** Порядок причин в списках выбора, легенде и фильтре. */
export const ABSENCE_TYPE_ORDER: readonly AbsenceType[] = absenceTypeSchema.options;

/** Наибольшая длительность одного отсутствия, дней (декрет — до трёх лет). */
export const ABSENCE_MAX_DAYS = 1100;
/** Наибольшее окно выборки графика, дней (год с запасом на края). */
export const ABSENCE_WINDOW_MAX_DAYS = 400;
/** За сколько дней до начала отсутствие показывается как «скоро». */
export const ABSENCE_UPCOMING_DAYS = 14;
/** Максимальное число записей, возвращаемое журналом истории за один запрос. */
export const ABSENCE_HISTORY_LIMIT = 300;

/** Причина для зрителя: закрытая причина постороннему читается как «Другое». */
export function publicAbsenceType(type: AbsenceType, canSeeRestricted: boolean): AbsenceType {
  return ABSENCE_TYPES[type].restricted && !canSeeRestricted ? 'other' : type;
}

/** Номер календарного дня `YYYY-MM-DD` (алиас общей `calendarDayNumber`). */
export const absenceDayNumber = calendarDayNumber;

/** Календарный день по номеру (алиас общей `calendarDateOf`). */
export const absenceDateOf = calendarDateOf;

/** Сдвиг даты на `days` календарных дней (алиас общей `shiftCalendarDate`). */
export const shiftAbsenceDate = shiftCalendarDate;

/** Календарных дней в периоде включительно (алиас общей `calendarDayCount`). */
export const absenceDayCount = calendarDayCount;

/** Период покрывает день (открытый — всё, начиная с начала). */
export function absenceCovers(
  period: { startDate: string; endDate: string | null },
  date: string,
): boolean {
  return period.startDate <= date && (period.endDate === null || period.endDate >= date);
}

/** Сколько дней периода попадает в окно `[from, to]` (включительно). */
export function absenceOverlapDays(
  period: { startDate: string; endDate: string | null },
  from: string,
  to: string,
): number {
  const start = period.startDate > from ? period.startDate : from;
  const end = period.endDate !== null && period.endDate < to ? period.endDate : to;
  return start > end ? 0 : absenceDayCount(start, end);
}

/** Главное из нескольких отсутствий: по приоритету причины, затем раньше начатое. */
export function pickPrimaryAbsence<T extends { type: AbsenceType; startDate: string }>(
  absences: readonly T[],
): T | null {
  let best: T | null = null;
  for (const item of absences) {
    if (
      !best ||
      ABSENCE_TYPES[item.type].priority > ABSENCE_TYPES[best.type].priority ||
      (ABSENCE_TYPES[item.type].priority === ABSENCE_TYPES[best.type].priority &&
        item.startDate < best.startDate)
    ) {
      best = item;
    }
  }
  return best;
}
