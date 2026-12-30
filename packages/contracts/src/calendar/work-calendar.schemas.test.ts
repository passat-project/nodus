import { describe, expect, it } from 'vitest';

import { workCalendarStrings } from '../i18n/ru-work-calendar.js';
import {
  buildBelarusFixedHolidays,
  buildBelarusPresetYear,
  formatWorkCalendarDayLabel,
  formatWorkCalendarShortLabel,
  indexWorkCalendar,
  isWorkCalendarDayOff,
  mergeWorkCalendarSections,
  putWorkCalendarYearBodySchema,
  resolveWorkCalendarDay,
  splitWorkCalendarIntoSections,
  workCalendarQuerySchema,
} from './work-calendar.schemas.js';

describe('work-calendar.schemas', () => {
  it('строит 9 фиксированных госпраздников РБ на любой год', () => {
    const days = buildBelarusFixedHolidays(2027);
    expect(days).toHaveLength(9);
    expect(days.map((d) => d.date)).toContain('2027-07-03');
    expect(days.map((d) => d.date)).toContain('2027-12-25');
  });

  it('корректно различает выходные, праздники и рабочие субботы по переносу', () => {
    const map = indexWorkCalendar(buildBelarusPresetYear(2026));
    // Обычная суббота — выходной
    expect(isWorkCalendarDayOff('2026-12-26', map)).toBe(true);
    // Обычный понедельник — будний
    expect(isWorkCalendarDayOff('2026-12-14', map)).toBe(false);
    // Праздник 25 декабря (пятница) — выходной
    expect(isWorkCalendarDayOff('2026-12-25', map)).toBe(true);
    // Перенесённый понедельник 20 апреля 2026 — выходной
    const offDay = resolveWorkCalendarDay('2026-04-20', map);
    expect(offDay.isDayOff).toBe(true);
    expect(offDay.isHolidayOverride).toBe(true);
    expect(formatWorkCalendarDayLabel(offDay.override)).toBe('Выходной (перенос на 25.04)');
    // Отработка суббота 25 апреля 2026 — рабочий день
    const workSat = resolveWorkCalendarDay('2026-04-25', map);
    expect(workSat.isDayOff).toBe(false);
    expect(workSat.isWorkdayOverride).toBe(true);
    expect(formatWorkCalendarDayLabel(workSat.override)).toBe('Рабочий день (перенос с 20.04)');
  });

  it('обратимо раскладывает календарь 2026 на секции праздников и пар переносов', () => {
    const original = buildBelarusPresetYear(2026);
    const { holidays, transfers } = splitWorkCalendarIntoSections(original);
    // 9 фиксированных + Радуница = 10 праздников, 1 пара переноса (20.04 <-> 25.04)
    expect(holidays).toHaveLength(10);
    expect(transfers).toHaveLength(1);
    expect(transfers[0]).toMatchObject({ offDate: '2026-04-20', workDate: '2026-04-25' });

    const merged = mergeWorkCalendarSections(holidays, transfers);
    expect(merged).toEqual(original);
  });

  it('отклоняет дублирующиеся даты в теле PUT /:year', () => {
    const res = putWorkCalendarYearBodySchema.safeParse({
      days: [
        { date: '2026-05-01', kind: 'holiday', name: 'Праздник труда' },
        { date: '2026-05-01', kind: 'holiday', name: 'Дубль' },
      ],
    });
    expect(res.success).toBe(false);
  });

  it('покрывает пресеты 2025/2027/2030, подписи дней, одиночные переносы и i18n-форматтеры (#2061)', () => {
    expect(buildBelarusPresetYear(2025).some((d) => d.date === '2025-04-29')).toBe(true);
    expect(buildBelarusPresetYear(2027).some((d) => d.date === '2027-05-11')).toBe(true);
    expect(buildBelarusPresetYear(2030)).toHaveLength(9);

    expect(formatWorkCalendarDayLabel(null)).toBeNull();
    expect(formatWorkCalendarShortLabel(null)).toBeNull();
    expect(formatWorkCalendarDayLabel({ date: '2026-04-25', kind: 'workday' })).toBe(
      workCalendarStrings.workdayFallbackLabel,
    );
    expect(formatWorkCalendarDayLabel({ date: '2026-05-01', kind: 'holiday' })).toBe(
      workCalendarStrings.holidayFallbackLabel,
    );
    expect(
      formatWorkCalendarShortLabel({
        date: '2026-04-25',
        kind: 'workday',
        transferDate: '2026-04-20',
      }),
    ).toContain('20.04');
    expect(formatWorkCalendarShortLabel({ date: '2026-04-25', kind: 'workday' })).toBe(
      workCalendarStrings.workdayShortFallbackLabel,
    );
    expect(
      formatWorkCalendarShortLabel({
        date: '2026-04-20',
        kind: 'holiday',
        transferDate: '2026-04-25',
      }),
    ).toContain('25.04');
    expect(formatWorkCalendarShortLabel({ date: '2026-05-01', kind: 'holiday' })).toBe(
      workCalendarStrings.holidayShortFallbackLabel,
    );

    const soloSplit = splitWorkCalendarIntoSections([
      { date: '2026-06-06', kind: 'workday', name: 'Суббота' },
    ]);
    expect(soloSplit.transfers).toHaveLength(1);
    expect(
      mergeWorkCalendarSections(
        [],
        [
          { id: '1', offDate: '', workDate: '2026-06-06', name: '' },
          { id: '2', offDate: '2026-06-08', workDate: '', name: '' },
        ],
      ),
    ).toHaveLength(2);

    expect(workCalendarQuerySchema.safeParse({ from: '2026-01-01' }).success).toBe(false);
    expect(
      workCalendarQuerySchema.safeParse({ from: '2026-12-31', to: '2026-01-01' }).success,
    ).toBe(false);
    expect(workCalendarStrings.summaryCounts(10, 1)).toContain('10');
    expect(workCalendarStrings.savedSuccess(2026)).toContain('2026');
    expect(workCalendarStrings.validationWrongYear(2026)).toContain('2026');
    expect(workCalendarStrings.validationDuplicateDate('2026-01-01')).toContain('2026-01-01');
  });
});
