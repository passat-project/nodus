import { z } from 'zod';

import { PLANNABLE_ABSENCE_TYPES, type PlannableAbsenceType } from './absence-types.js';

/** Наибольшее число календарных дней для окна напоминания о плановом отсутствии (#1485). */
export const ABSENCE_REMINDER_DAYS_MAX = 365;
/** Наибольшее число рабочих дней для срочного (красного) порога (#1485). */
export const ABSENCE_URGENT_WORKDAYS_MAX = 30;

/**
 * Правило напоминаний и срочного порога для одного типа отсутствия (#1485):
 * - `reminderDays` — за сколько календарных дней до начала заявка входит в окно
 *   напоминания и серый счётчик (`null` = напоминания для типа выключены);
 * - `urgentWorkdays` — за сколько рабочих дней (Пн–Пт) до начала заявка краснеет
 *   (`0` = только день начала и просроченные).
 */
export const absenceTypeReminderRuleSchema = z
  .object({
    reminderDays: z.number().int().min(1).max(ABSENCE_REMINDER_DAYS_MAX).nullable(),
    urgentWorkdays: z.number().int().min(0).max(ABSENCE_URGENT_WORKDAYS_MAX),
  })
  .strict();
export type AbsenceTypeReminderRule = z.infer<typeof absenceTypeReminderRuleSchema>;

/** Карта правил по всем 12 согласуемым типам отсутствий (без «Прогула»). */
export const absenceSettingsRulesSchema = z
  .object({
    vacation: absenceTypeReminderRuleSchema,
    sick: absenceTypeReminderRuleSchema,
    business_trip: absenceTypeReminderRuleSchema,
    unpaid: absenceTypeReminderRuleSchema,
    parental: absenceTypeReminderRuleSchema,
    study: absenceTypeReminderRuleSchema,
    social: absenceTypeReminderRuleSchema,
    day_off: absenceTypeReminderRuleSchema,
    parental_day: absenceTypeReminderRuleSchema,
    duty: absenceTypeReminderRuleSchema,
    medical_checkup: absenceTypeReminderRuleSchema,
    other: absenceTypeReminderRuleSchema,
  })
  .strict();
export type AbsenceSettingsRules = z.infer<typeof absenceSettingsRulesSchema>;

/**
 * Настройки согласования и напоминаний модуля «Отсутствия» (`portal_settings` →
 * ключ `'absences.settings'`, #1485).
 */
export const absenceSettingsSchema = z.object({
  rules: absenceSettingsRulesSchema,
  /** Напоминать ли сотруднику о приближении его планового отсутствия. */
  notifyEmployee: z.boolean(),
  updatedAt: z.iso.datetime().nullable(),
});
export type AbsenceSettings = z.infer<typeof absenceSettingsSchema>;

/**
 * Тело `PATCH /api/v1/absences/settings` (#1485): частичное или полное обновление
 * правил по типам и тумблера напоминаний сотруднику (без `.default()`, страж update-схем).
 */
export const updateAbsenceSettingsBodySchema = z
  .object({
    rules: absenceSettingsRulesSchema.partial().optional(),
    notifyEmployee: z.boolean().optional(),
  })
  .strict()
  .refine(
    (body) =>
      body.notifyEmployee !== undefined ||
      (body.rules !== undefined && Object.keys(body.rules).length > 0),
    { message: 'empty settings patch' },
  );
export type UpdateAbsenceSettingsBody = z.infer<typeof updateAbsenceSettingsBodySchema>;

/** Стартовые умолчания по ТК РБ (#1485):
 *  - Трудовой отпуск: 21 календарный день (запас к ст. 169 ТК РБ — 15 дней) и
 *    3 рабочих дня (запас к ст. 176 ТК РБ — выплата отпускных за 2 дня);
 *  - Остальные 11 типов: 7 календарных дней и 1 рабочий день. */
export const DEFAULT_ABSENCE_SETTINGS: Omit<AbsenceSettings, 'updatedAt'> = {
  rules: {
    vacation: { reminderDays: 21, urgentWorkdays: 3 },
    sick: { reminderDays: 7, urgentWorkdays: 1 },
    business_trip: { reminderDays: 7, urgentWorkdays: 1 },
    unpaid: { reminderDays: 7, urgentWorkdays: 1 },
    parental: { reminderDays: 7, urgentWorkdays: 1 },
    study: { reminderDays: 7, urgentWorkdays: 1 },
    social: { reminderDays: 7, urgentWorkdays: 1 },
    day_off: { reminderDays: 7, urgentWorkdays: 1 },
    parental_day: { reminderDays: 7, urgentWorkdays: 1 },
    duty: { reminderDays: 7, urgentWorkdays: 1 },
    medical_checkup: { reminderDays: 7, urgentWorkdays: 1 },
    other: { reminderDays: 7, urgentWorkdays: 1 },
  },
  notifyEmployee: true,
};

/**
 * Толерантная сборка настроек из сырого JSONB (`portal_settings`) с фолбэком на
 * `DEFAULT_ABSENCE_SETTINGS`: битое или отсутствующее поле не роняет API и воркер.
 */
export function mergeAbsenceSettings(
  raw: unknown,
  updatedAt: string | null = null,
): AbsenceSettings {
  const source =
    raw && typeof raw === 'object'
      ? (raw as Record<string, unknown>)
      : ({} as Record<string, unknown>);
  const rawRules =
    source.rules && typeof source.rules === 'object'
      ? (source.rules as Record<string, unknown>)
      : {};
  const rules = { ...DEFAULT_ABSENCE_SETTINGS.rules };
  for (const type of PLANNABLE_ABSENCE_TYPES) {
    const parsed = absenceTypeReminderRuleSchema.safeParse(rawRules[type]);
    if (parsed.success) {
      rules[type as PlannableAbsenceType] = parsed.data;
    }
  }
  const notifyEmployee =
    typeof source.notifyEmployee === 'boolean'
      ? source.notifyEmployee
      : DEFAULT_ABSENCE_SETTINGS.notifyEmployee;
  return { rules, notifyEmployee, updatedAt };
}
