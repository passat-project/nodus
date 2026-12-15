import { z } from 'zod';

import {
  ABSENCE_TYPES,
  absenceDateOf,
  absenceDayNumber,
  shiftAbsenceDate,
  type AbsenceStatus,
  type AbsenceType,
  type PlannableAbsenceType,
} from './absence-types.js';
import {
  DEFAULT_ABSENCE_SETTINGS,
  type AbsenceSettings,
  type AbsenceTypeReminderRule,
} from './absence-settings.schemas.js';

/** Категория срочности заявки для UI-бейджей и фильтра «Срочно» (#1485). */
export const absenceUrgencySchema = z.enum(['overdue', 'urgent', 'soon', 'later']);
export type AbsenceUrgency = z.infer<typeof absenceUrgencySchema>;

/** Уровень состояния заявки, в котором сотрудник её уже просмотрел (#1485):
 *  переход в более срочный уровень автоматически делает заявку непрочитанной. */
export const absenceSeenTierSchema = z.enum([
  'planned_normal',
  'planned_urgent',
  'confirmed',
  'rejected',
]);
export type AbsenceSeenTier = z.infer<typeof absenceSeenTierSchema>;

/** Результат классификации `planned`-заявки относительно настроек и «сегодня». */
export interface AbsenceUrgencyInfo {
  /** Срочный уровень для UI-чипа. */
  urgency: AbsenceUrgency;
  /** Дата начала уже прошла (`startDate < today`). */
  isOverdue: boolean;
  /** В пределах срочного (красного) порога или просрочена. */
  isUrgent: boolean;
  /** В пределах окна напоминания своего типа (серый порог или срочнее). */
  inReminderWindow: boolean;
  /** Календарных дней до начала (`< 0` — просрочено, `0` — сегодня). */
  daysUntilStart: number;
}

/** Безопасное извлечение правила по типу (`absenteeism` не участвует в напоминаниях). */
export function absenceRuleForType(
  type: AbsenceType,
  settings: Pick<AbsenceSettings, 'rules'> = DEFAULT_ABSENCE_SETTINGS,
): AbsenceTypeReminderRule | null {
  if (ABSENCE_TYPES[type].restricted) return null;
  return settings.rules[type as PlannableAbsenceType] ?? DEFAULT_ABSENCE_SETTINGS.rules.other;
}

/**
 * Прибавляет `workdays` рабочих дней (Пн–Пт) к дате `YYYY-MM-DD` целочисленной
 * UTC-арифметикой без выделения `Intl.DateTimeFormat` на каждую строку (#1485).
 */
export function addAbsenceWorkdays(today: string, workdays: number): string {
  if (workdays <= 0) return today;
  let dayNum = absenceDayNumber(today);
  // 1970-01-01 — четверг (4): даёт день недели 0=Вс, 1=Пн .. 6=Сб.
  let remaining = workdays;
  while (remaining > 0) {
    dayNum += 1;
    const dow = (((dayNum + 4) % 7) + 7) % 7;
    if (dow !== 0 && dow !== 6) {
      remaining -= 1;
    }
  }
  return absenceDateOf(dayNum);
}

/**
 * Классифицирует срочность заявки относительно настроек порогов и даты компании (#1485).
 * Приоритет: `isUrgent > inReminderWindow` (даже если `reminderDays` выключено или
 * настроено меньше красного порога, красный порог срабатывает гарантированно).
 */
export function classifyAbsenceUrgency(
  absence: { type: AbsenceType; startDate: string },
  settings: Pick<AbsenceSettings, 'rules'> = DEFAULT_ABSENCE_SETTINGS,
  today: string,
): AbsenceUrgencyInfo {
  const daysUntilStart = absenceDayNumber(absence.startDate) - absenceDayNumber(today);
  const rule = absenceRuleForType(absence.type, settings);
  if (!rule) {
    return {
      urgency: 'later',
      isOverdue: false,
      isUrgent: false,
      inReminderWindow: false,
      daysUntilStart,
    };
  }
  const urgentCutoff = addAbsenceWorkdays(today, rule.urgentWorkdays);
  const reminderCutoff =
    rule.reminderDays !== null ? shiftAbsenceDate(today, rule.reminderDays) : null;

  const isOverdue = absence.startDate < today;
  const isUrgent = absence.startDate <= urgentCutoff;
  const inReminderWindow =
    isUrgent || (reminderCutoff !== null && absence.startDate <= reminderCutoff);

  const urgency: AbsenceUrgency = isOverdue
    ? 'overdue'
    : isUrgent
      ? 'urgent'
      : inReminderWindow
        ? 'soon'
        : 'later';

  return { urgency, isOverdue, isUrgent, inReminderWindow, daysUntilStart };
}

/**
 * Текущий уровень уведомления сотрудника для расчёта счётчика «Мои» и прочтения (#1485).
 * Возвращает `null`, если запись не даёт счётчика (прогул или дальний план за окном).
 */
export function computeEmployeeSeenTier(
  absence: { type: AbsenceType; status: AbsenceStatus; startDate: string },
  settings: Pick<AbsenceSettings, 'rules'> = DEFAULT_ABSENCE_SETTINGS,
  today: string,
): AbsenceSeenTier | null {
  if (ABSENCE_TYPES[absence.type].restricted) return null;
  if (absence.status === 'rejected') return 'rejected';
  if (absence.status === 'confirmed') return 'confirmed';
  const info = classifyAbsenceUrgency(absence, settings, today);
  if (info.isUrgent) return 'planned_urgent';
  if (info.inReminderWindow) return 'planned_normal';
  return null;
}

/**
 * Наибольший календарный горизонт вперёд (дней), который обязан просматривать
 * утренний BullMQ-воркер напоминаний с учётом и `reminderDays`, и `urgentWorkdays`.
 */
export function maxAbsenceReminderHorizonDays(
  settings: Pick<AbsenceSettings, 'rules'> = DEFAULT_ABSENCE_SETTINGS,
): number {
  let maxDays = 1;
  for (const rule of Object.values(settings.rules)) {
    const reminderSpan = rule.reminderDays ?? 0;
    // Запас под выходные Пн–Пт (до 2 выходных на каждые 5 рабочих дней + буфер 6).
    const urgentSpan = rule.urgentWorkdays * 2 + 6;
    maxDays = Math.max(maxDays, reminderSpan, urgentSpan);
  }
  return maxDays;
}
