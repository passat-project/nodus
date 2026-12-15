import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  DEFAULT_ABSENCE_SETTINGS,
  absenceSettingsSchema,
  mergeAbsenceSettings,
  updateAbsenceSettingsBodySchema,
} from './absence-settings.schemas.js';
import {
  addAbsenceWorkdays,
  classifyAbsenceUrgency,
  computeEmployeeSeenTier,
  maxAbsenceReminderHorizonDays,
} from './absence-urgency.js';
import {
  absenceCountersSchema,
  absenceRequestsQuerySchema,
  absenceRequestsResponseSchema,
  approveAbsenceBodySchema,
  markAbsenceRequestsSeenBodySchema,
  rejectAbsenceBodySchema,
} from './absence-requests.schemas.js';

describe('настройки напоминаний и срочность заявок (#1485)', () => {
  // Пятница 2026-12-18 (Минск): +1 рабочий день = понедельник 2026-12-21; +3 раб. дня = среда 2026-12-23.
  const friday = '2026-12-18';

  it('классифицирует отпуск по дефолтам ТК РБ (21 кал. дн. / 3 раб. дн.)', () => {
    expect(
      classifyAbsenceUrgency(
        { type: 'vacation', startDate: '2026-12-17' },
        DEFAULT_ABSENCE_SETTINGS,
        friday,
      ),
    ).toMatchObject({
      urgency: 'overdue',
      isOverdue: true,
      isUrgent: true,
      inReminderWindow: true,
    });

    // Понедельник 2026-12-21 и среда 2026-12-23 — в пределах 3 рабочих дней от пятницы 18.12.
    expect(
      classifyAbsenceUrgency(
        { type: 'vacation', startDate: '2026-12-23' },
        DEFAULT_ABSENCE_SETTINGS,
        friday,
      ),
    ).toMatchObject({ urgency: 'urgent', isUrgent: true, inReminderWindow: true });

    // Четверг 2026-12-24 — уже за 3 рабочими днями, но внутри окна 21 дня.
    expect(
      classifyAbsenceUrgency(
        { type: 'vacation', startDate: '2026-12-24' },
        DEFAULT_ABSENCE_SETTINGS,
        friday,
      ),
    ).toMatchObject({ urgency: 'soon', isUrgent: false, inReminderWindow: true });

    // Май 2027 — дальний план за пределами окна 21 дня.
    expect(
      classifyAbsenceUrgency(
        { type: 'vacation', startDate: '2027-05-10' },
        DEFAULT_ABSENCE_SETTINGS,
        friday,
      ),
    ).toMatchObject({ urgency: 'later', isUrgent: false, inReminderWindow: false });
  });

  it('классифицирует обычный тип (больничный) по 7 кал. дн. / 1 раб. дн. и прогул как безопасный no-op', () => {
    // Понедельник 2026-12-21 от пятницы 18.12 — 1 рабочий день → urgent.
    expect(
      classifyAbsenceUrgency(
        { type: 'sick', startDate: '2026-12-21' },
        DEFAULT_ABSENCE_SETTINGS,
        friday,
      ),
    ).toMatchObject({ urgency: 'urgent', isUrgent: true });

    expect(
      classifyAbsenceUrgency(
        { type: 'absenteeism', startDate: friday },
        DEFAULT_ABSENCE_SETTINGS,
        friday,
      ),
    ).toMatchObject({ urgency: 'later', isUrgent: false, inReminderWindow: false });
  });

  it('приоритет isUrgent > inReminderWindow даже если reminderDays выключен (null)', () => {
    const settings = mergeAbsenceSettings({
      rules: { sick: { reminderDays: null, urgentWorkdays: 1 } },
    });
    expect(
      classifyAbsenceUrgency({ type: 'sick', startDate: '2026-12-21' }, settings, friday),
    ).toMatchObject({ urgency: 'urgent', isUrgent: true, inReminderWindow: true });
    expect(
      classifyAbsenceUrgency({ type: 'sick', startDate: '2026-12-22' }, settings, friday),
    ).toMatchObject({ urgency: 'later', isUrgent: false, inReminderWindow: false });
  });

  it('вычисляет employeeSeenTier для всех статусов и игнорирует прогул', () => {
    expect(
      computeEmployeeSeenTier(
        { type: 'vacation', status: 'rejected', startDate: '2027-05-01' },
        DEFAULT_ABSENCE_SETTINGS,
        friday,
      ),
    ).toBe('rejected');
    expect(
      computeEmployeeSeenTier(
        { type: 'vacation', status: 'confirmed', startDate: '2027-05-01' },
        DEFAULT_ABSENCE_SETTINGS,
        friday,
      ),
    ).toBe('confirmed');
    expect(
      computeEmployeeSeenTier(
        { type: 'vacation', status: 'planned', startDate: '2026-12-23' },
        DEFAULT_ABSENCE_SETTINGS,
        friday,
      ),
    ).toBe('planned_urgent');
    expect(
      computeEmployeeSeenTier(
        { type: 'vacation', status: 'planned', startDate: '2026-12-24' },
        DEFAULT_ABSENCE_SETTINGS,
        friday,
      ),
    ).toBe('planned_normal');
    expect(
      computeEmployeeSeenTier(
        { type: 'vacation', status: 'planned', startDate: '2027-05-01' },
        DEFAULT_ABSENCE_SETTINGS,
        friday,
      ),
    ).toBeNull();
    expect(
      computeEmployeeSeenTier(
        { type: 'absenteeism', status: 'confirmed', startDate: friday },
        DEFAULT_ABSENCE_SETTINGS,
        friday,
      ),
    ).toBeNull();
  });

  it('mergeAbsenceSettings толерантен к битому JSON и maxAbsenceReminderHorizonDays учитывает urgentWorkdays', () => {
    const merged = mergeAbsenceSettings({
      rules: { vacation: { reminderDays: null, urgentWorkdays: 20 }, sick: 'broken' },
      notifyEmployee: false,
    });
    expect(merged.rules.vacation).toEqual({ reminderDays: null, urgentWorkdays: 20 });
    expect(merged.rules.sick).toEqual(DEFAULT_ABSENCE_SETTINGS.rules.sick);
    expect(merged.notifyEmployee).toBe(false);
    expect(maxAbsenceReminderHorizonDays(merged)).toBeGreaterThanOrEqual(46);
  });

  it('схемы заявок, решений и настроек сериализуются в OpenAPI JSON Schema и валидируют края', () => {
    expect(() => z.toJSONSchema(absenceSettingsSchema)).not.toThrow();
    expect(() => z.toJSONSchema(absenceCountersSchema)).not.toThrow();
    expect(() => z.toJSONSchema(absenceRequestsQuerySchema)).not.toThrow();
    expect(() => z.toJSONSchema(absenceRequestsResponseSchema)).not.toThrow();
    expect(() => z.toJSONSchema(approveAbsenceBodySchema)).not.toThrow();
    expect(() => z.toJSONSchema(rejectAbsenceBodySchema)).not.toThrow();
    expect(() => z.toJSONSchema(markAbsenceRequestsSeenBodySchema)).not.toThrow();

    expect(updateAbsenceSettingsBodySchema.safeParse({}).success).toBe(false);
    expect(updateAbsenceSettingsBodySchema.safeParse({ rules: {} }).success).toBe(false);
    expect(rejectAbsenceBodySchema.safeParse({ comment: '   ' }).success).toBe(false);
    expect(rejectAbsenceBodySchema.safeParse({ comment: 'Не совпадает с графиком' }).success).toBe(
      true,
    );
    expect(markAbsenceRequestsSeenBodySchema.safeParse({ all: true }).success).toBe(true);
    expect(markAbsenceRequestsSeenBodySchema.safeParse({ ids: [] }).success).toBe(false);
    // «Прогул» не допускается в фильтре списка заявок (#1485, I8).
    expect(absenceRequestsQuerySchema.safeParse({ type: 'absenteeism' }).success).toBe(false);
    expect(absenceRequestsQuerySchema.safeParse({ type: 'vacation' }).success).toBe(true);
    // Проверка addAbsenceWorkdays: 0 дней, пятница/суббота/воскресенье.
    expect(addAbsenceWorkdays('2026-12-18', 0)).toBe('2026-12-18');
    expect(addAbsenceWorkdays('2026-12-18', 1)).toBe('2026-12-21');
    expect(addAbsenceWorkdays('2026-12-19', 1)).toBe('2026-12-21');
    expect(addAbsenceWorkdays('2026-12-20', 1)).toBe('2026-12-21');
    expect(addAbsenceWorkdays('2026-12-18', 3)).toBe('2026-12-23');
  });
});
