import { describe, expect, it } from 'vitest';

import {
  ABSENCE_COMMENT_MAX,
  checkAbsencePeriod,
  createAbsenceBodySchema,
  listAbsencesQuerySchema,
  updateAbsenceBodySchema,
} from './absence.schemas.js';

const USER = '00000000-0000-4000-8000-000000000001';

describe('checkAbsencePeriod (#1097)', () => {
  const base = { type: 'vacation', status: 'confirmed', startDate: '2026-12-10' } as const;

  it('обычный период проходит', () => {
    expect(checkAbsencePeriod({ ...base, endDate: '2026-12-24' })).toBeNull();
    expect(checkAbsencePeriod({ ...base, endDate: '2026-12-10' })).toBeNull();
  });

  it('конец раньше начала', () => {
    expect(checkAbsencePeriod({ ...base, endDate: '2026-12-09' })).toBe('end_before_start');
  });

  it('без даты окончания — только больничный и только оформленный', () => {
    expect(checkAbsencePeriod({ ...base, endDate: null })).toBe('open_end_not_allowed');
    expect(checkAbsencePeriod({ ...base, type: 'sick', endDate: null })).toBeNull();
    expect(checkAbsencePeriod({ ...base, type: 'sick', status: 'planned', endDate: null })).toBe(
      'status_not_allowed',
    );
  });

  it('по графику — только трудовой отпуск', () => {
    expect(checkAbsencePeriod({ ...base, status: 'planned', endDate: '2026-12-24' })).toBeNull();
    expect(
      checkAbsencePeriod({
        ...base,
        type: 'business_trip',
        status: 'planned',
        endDate: '2026-12-24',
      }),
    ).toBe('status_not_allowed');
  });

  it('длиннее трёх лет — отказ', () => {
    expect(checkAbsencePeriod({ ...base, type: 'parental', endDate: '2029-12-09' })).toBeNull();
    expect(checkAbsencePeriod({ ...base, type: 'parental', endDate: '2030-01-10' })).toBe(
      'too_long',
    );
  });
});

describe('createAbsenceBodySchema', () => {
  const body = { userId: USER, type: 'vacation', startDate: '2026-12-10', endDate: '2026-12-24' };

  it('принимает минимальное тело и обрезает пробелы комментария', () => {
    const parsed = createAbsenceBodySchema.parse({ ...body, comment: '  по графику  ' });
    expect(parsed.comment).toBe('по графику');
    expect(parsed.status).toBeUndefined();
  });

  it('лишние поля и негодный период отклоняются', () => {
    expect(createAbsenceBodySchema.safeParse({ ...body, canEdit: true }).success).toBe(false);
    expect(createAbsenceBodySchema.safeParse({ ...body, endDate: '2026-12-01' }).success).toBe(
      false,
    );
    expect(createAbsenceBodySchema.safeParse({ ...body, endDate: null }).success).toBe(false);
    expect(
      createAbsenceBodySchema.safeParse({ ...body, comment: 'я'.repeat(ABSENCE_COMMENT_MAX + 1) })
        .success,
    ).toBe(false);
  });

  it('правка отпуска вместе с больничным — только у больничного; продление требует даты окончания', () => {
    const sick = { ...body, type: 'sick' };
    expect(createAbsenceBodySchema.safeParse({ ...sick, vacationAdjust: 'extend' }).success).toBe(
      true,
    );
    expect(
      createAbsenceBodySchema.safeParse({ ...sick, endDate: null, vacationAdjust: 'cut' }).success,
    ).toBe(true);
    expect(
      createAbsenceBodySchema.safeParse({ ...sick, endDate: null, vacationAdjust: 'extend' })
        .success,
    ).toBe(false);
    expect(createAbsenceBodySchema.safeParse({ ...body, vacationAdjust: 'cut' }).success).toBe(
      false,
    );
    expect(createAbsenceBodySchema.safeParse({ ...body, vacationAdjust: 'none' }).success).toBe(
      true,
    );
  });
});

describe('updateAbsenceBodySchema', () => {
  it('пустая правка и чужие поля отклоняются; сотрудник не меняется', () => {
    expect(updateAbsenceBodySchema.safeParse({}).success).toBe(false);
    expect(updateAbsenceBodySchema.safeParse({ userId: USER }).success).toBe(false);
    expect(updateAbsenceBodySchema.safeParse({ endDate: null }).success).toBe(true);
    expect(updateAbsenceBodySchema.safeParse({ substituteId: null }).success).toBe(true);
  });
});

describe('listAbsencesQuerySchema', () => {
  it('окно до 400 дней, границы по порядку', () => {
    const ok = { from: '2026-01-01', to: '2026-12-31' };
    expect(listAbsencesQuerySchema.safeParse(ok).success).toBe(true);
    expect(listAbsencesQuerySchema.safeParse({ from: ok.to, to: ok.from }).success).toBe(false);
    expect(listAbsencesQuerySchema.safeParse({ ...ok, to: '2027-06-01' }).success).toBe(false);
    expect(listAbsencesQuerySchema.safeParse({ ...ok, userId: 'x' }).success).toBe(false);
  });
});
