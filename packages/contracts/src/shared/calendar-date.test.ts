import { describe, expect, it } from 'vitest';

import {
  calendarDateOf,
  calendarDayCount,
  calendarDayNumber,
  shiftCalendarDate,
} from './calendar-date.js';

describe('calendar-date: чистая календарная арифметика', () => {
  it('переводит YYYY-MM-DD в номер дня и обратно без сдвигов пояса', () => {
    const day = calendarDayNumber('2026-12-13');
    expect(calendarDateOf(day)).toBe('2026-12-13');
    expect(calendarDateOf(calendarDayNumber('2024-02-29'))).toBe('2024-02-29');
  });

  it('сдвигает дату через границы месяцев и високосный февраль', () => {
    expect(shiftCalendarDate('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftCalendarDate('2024-02-28', 1)).toBe('2024-02-29');
    expect(shiftCalendarDate('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('считает число дней включительно, включая открытый период', () => {
    expect(calendarDayCount('2026-12-10', '2026-12-10')).toBe(1);
    expect(calendarDayCount('2026-12-10', '2026-12-15')).toBe(6);
    expect(calendarDayCount('2026-12-10', null, '2026-12-13')).toBe(4);
    expect(calendarDayCount('2026-12-15', '2026-12-10')).toBe(0);
  });
});
