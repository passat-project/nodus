import { describe, expect, it } from 'vitest';

import {
  buildBelarusFixedHolidays,
  buildBelarusPresetYear,
  formatWorkCalendarDayLabel,
  indexWorkCalendar,
  isWorkCalendarDayOff,
  mergeWorkCalendarSections,
  putWorkCalendarYearBodySchema,
  resolveWorkCalendarDay,
  splitWorkCalendarIntoSections,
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
});
