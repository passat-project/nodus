import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  ABSENCE_COMMENT_MAX,
  absenceHistoryEntrySchema,
  absenceHistoryQuerySchema,
  absenceHistorySnapshotSchema,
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

  it('без даты окончания — больничный допускается и оформленным, и запланированным (#1485)', () => {
    expect(checkAbsencePeriod({ ...base, endDate: null })).toBe('open_end_not_allowed');
    expect(checkAbsencePeriod({ ...base, type: 'sick', endDate: null })).toBeNull();
    expect(
      checkAbsencePeriod({ ...base, type: 'sick', status: 'planned', endDate: null }),
    ).toBeNull();
  });

  it('planned разрешён для всех причин кроме Прогула; rejected запрещён (#1485)', () => {
    expect(checkAbsencePeriod({ ...base, status: 'planned', endDate: '2026-12-24' })).toBeNull();
    expect(
      checkAbsencePeriod({
        ...base,
        type: 'business_trip',
        status: 'planned',
        endDate: '2026-12-24',
      }),
    ).toBeNull();
    expect(
      checkAbsencePeriod({
        ...base,
        type: 'absenteeism',
        status: 'planned',
        endDate: '2026-12-24',
      }),
    ).toBe('status_not_allowed');
    expect(checkAbsencePeriod({ ...base, status: 'rejected', endDate: '2026-12-24' })).toBe(
      'status_not_allowed',
    );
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
  it('валидирует время частичного дня при создании', () => {
    const oneDay = { ...body, endDate: body.startDate };
    expect(
      createAbsenceBodySchema.safeParse({ ...oneDay, startTime: '15:00', endTime: '17:00' })
        .success,
    ).toBe(true);
    expect(
      createAbsenceBodySchema.safeParse({ ...oneDay, startTime: '15:00', endTime: null }).success,
    ).toBe(false);
    expect(
      createAbsenceBodySchema.safeParse({ ...oneDay, startTime: '17:00', endTime: '15:00' })
        .success,
    ).toBe(false);
    expect(
      createAbsenceBodySchema.safeParse({ ...body, startTime: '15:00', endTime: '17:00' }).success,
    ).toBe(false);
    expect(
      createAbsenceBodySchema.safeParse({
        ...body,
        type: 'sick',
        endDate: null,
        startTime: '15:00',
        endTime: '17:00',
      }).success,
    ).toBe(false);
  });
});

describe('updateAbsenceBodySchema', () => {
  it('пустая правка, rejected и чужие поля отклоняются; сотрудник не меняется', () => {
    expect(updateAbsenceBodySchema.safeParse({}).success).toBe(false);
    expect(updateAbsenceBodySchema.safeParse({ userId: USER }).success).toBe(false);
    expect(updateAbsenceBodySchema.safeParse({ status: 'rejected' }).success).toBe(false);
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

  it('парсит includeDeactivated из строки и boolean (#1873)', () => {
    const ok = { from: '2026-01-01', to: '2026-01-31' };
    expect(listAbsencesQuerySchema.parse(ok).includeDeactivated).toBeUndefined();
    expect(
      listAbsencesQuerySchema.parse({ ...ok, includeDeactivated: 'true' }).includeDeactivated,
    ).toBe(true);
    expect(
      listAbsencesQuerySchema.parse({ ...ok, includeDeactivated: 'false' }).includeDeactivated,
    ).toBe(false);
    expect(
      listAbsencesQuerySchema.parse({ ...ok, includeDeactivated: true }).includeDeactivated,
    ).toBe(true);
    expect(
      listAbsencesQuerySchema.safeParse({ ...ok, includeDeactivated: 'invalid' }).success,
    ).toBe(false);
  });
});

describe('absenceHistorySnapshotSchema и absenceHistoryQuerySchema', () => {
  it('старые снимки истории без ключей startTime/endTime приводятся к null', () => {
    const parsed = absenceHistorySnapshotSchema.parse({
      type: 'vacation',
      status: 'confirmed',
      startDate: '2026-12-10',
      endDate: '2026-12-24',
    });
    expect(parsed.startTime).toBeNull();
    expect(parsed.endTime).toBeNull();
  });

  it('схема истории сериализуется в OpenAPI JSON Schema без ошибок transform', () => {
    expect(() => z.toJSONSchema(absenceHistoryEntrySchema)).not.toThrow();
    expect(() => z.toJSONSchema(absenceHistoryQuerySchema)).not.toThrow();
  });

  it('запрос истории проверяет порядок границ и лимит ширины окна', () => {
    expect(
      absenceHistoryQuerySchema.safeParse({ from: '2026-12-01', to: '2026-12-31' }).success,
    ).toBe(true);
    expect(
      absenceHistoryQuerySchema.safeParse({ from: '2026-12-31', to: '2026-12-01' }).success,
    ).toBe(false);
    expect(
      absenceHistoryQuerySchema.safeParse({ from: '2025-01-01', to: '2026-12-31' }).success,
    ).toBe(false);
  });
});
