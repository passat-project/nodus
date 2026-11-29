import { describe, expect, it } from 'vitest';

import { ui } from '../i18n/ru.js';
import {
  ABSENCE_TYPES,
  ABSENCE_TYPE_ORDER,
  absenceCovers,
  absenceDateOf,
  absenceDayCount,
  absenceDayNumber,
  absenceOverlapDays,
  absenceTypeSchema,
  pickPrimaryAbsence,
  publicAbsenceType,
  shiftAbsenceDate,
} from './absence-types.js';

describe('каталог причин отсутствия (#1097)', () => {
  it('у каждой причины есть свойства и все три подписи', () => {
    for (const type of absenceTypeSchema.options) {
      expect(ABSENCE_TYPES[type], type).toBeDefined();
      expect(ui.absences.types[type], type).toBeTruthy();
      expect(ui.absences.typesShort[type], type).toBeTruthy();
      expect(ui.absences.phrases[type], type).toBeTruthy();
      expect(ui.absences.upcoming[type], type).toBeTruthy();
    }
    expect(ABSENCE_TYPE_ORDER).toEqual(absenceTypeSchema.options);
  });

  it('приоритеты причин уникальны: главное отсутствие дня определяется однозначно', () => {
    const priorities = absenceTypeSchema.options.map((type) => ABSENCE_TYPES[type].priority);
    expect(new Set(priorities).size).toBe(priorities.length);
  });

  it('без даты окончания — только больничный; по графику — только трудовой отпуск', () => {
    const openEnded = absenceTypeSchema.options.filter((type) => ABSENCE_TYPES[type].openEnded);
    const plannable = absenceTypeSchema.options.filter((type) => ABSENCE_TYPES[type].plannable);
    expect(openEnded).toEqual(['sick']);
    expect(plannable).toEqual(['vacation']);
  });

  it('прогул: себе не ставится и постороннему читается как «Другое»', () => {
    expect(ABSENCE_TYPES.absenteeism.selfService).toBe(false);
    expect(publicAbsenceType('absenteeism', false)).toBe('other');
    expect(publicAbsenceType('absenteeism', true)).toBe('absenteeism');
    expect(publicAbsenceType('vacation', false)).toBe('vacation');
  });
});

describe('календарные дни отсутствия', () => {
  it('номер дня и дата обратимы, сдвиг переходит границы месяца и года', () => {
    expect(absenceDateOf(absenceDayNumber('2026-12-31'))).toBe('2026-12-31');
    expect(shiftAbsenceDate('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftAbsenceDate('2028-03-01', -1)).toBe('2028-02-29');
  });

  it('длительность — включительно; открытый период считается до указанного дня', () => {
    expect(absenceDayCount('2026-12-10', '2026-12-10')).toBe(1);
    expect(absenceDayCount('2026-12-10', '2026-12-24')).toBe(15);
    expect(absenceDayCount('2026-12-10', null, '2026-12-12')).toBe(3);
    expect(absenceDayCount('2026-12-10', null)).toBe(1);
    expect(absenceDayCount('2026-12-10', '2026-12-01')).toBe(0);
  });

  it('покрытие дня: границы входят, открытый период покрывает всё после начала', () => {
    const period = { startDate: '2026-12-10', endDate: '2026-12-24' };
    expect(absenceCovers(period, '2026-12-10')).toBe(true);
    expect(absenceCovers(period, '2026-12-24')).toBe(true);
    expect(absenceCovers(period, '2026-12-09')).toBe(false);
    expect(absenceCovers(period, '2026-12-25')).toBe(false);
    expect(absenceCovers({ startDate: '2026-12-10', endDate: null }, '2027-06-01')).toBe(true);
  });

  it('пересечение с окном считает только общие дни', () => {
    const period = { startDate: '2026-12-20', endDate: '2027-01-10' };
    expect(absenceOverlapDays(period, '2027-01-01', '2027-12-31')).toBe(10);
    expect(absenceOverlapDays(period, '2026-01-01', '2026-12-31')).toBe(12);
    expect(absenceOverlapDays(period, '2027-02-01', '2027-02-28')).toBe(0);
    expect(
      absenceOverlapDays({ startDate: '2026-12-30', endDate: null }, '2026-12-01', '2026-12-31'),
    ).toBe(2);
  });
});

describe('главное отсутствие дня', () => {
  it('больничный важнее отпуска; при равной причине — раньше начатое', () => {
    const vacation = { type: 'vacation' as const, startDate: '2026-12-01' };
    const sick = { type: 'sick' as const, startDate: '2026-12-05' };
    const later = { type: 'vacation' as const, startDate: '2026-12-03' };
    expect(pickPrimaryAbsence([vacation, sick])).toBe(sick);
    expect(pickPrimaryAbsence([later, vacation])).toBe(vacation);
    expect(pickPrimaryAbsence([])).toBeNull();
  });
});
