import { describe, expect, it } from 'vitest';

import { checkAbsenceTime, timeSchema } from './absence.schemas.js';

describe('checkAbsenceTime (#1097)', () => {
  const day = { startDate: '2026-12-10', endDate: '2026-12-10' };

  it('весь день — обе границы пустые', () => {
    expect(checkAbsenceTime({ ...day, startTime: null, endTime: null })).toBeNull();
  });

  it('обе границы вместе и конец позже начала', () => {
    expect(checkAbsenceTime({ ...day, startTime: '15:00', endTime: '17:00' })).toBeNull();
    expect(checkAbsenceTime({ ...day, startTime: '15:00', endTime: null })).toBe('time_pair');
    expect(checkAbsenceTime({ ...day, startTime: '17:00', endTime: '15:00' })).toBe('time_range');
    expect(checkAbsenceTime({ ...day, startTime: '15:00', endTime: '15:00' })).toBe('time_range');
  });

  it('частичный день — только для однодневного отсутствия (многодневный и открытый период запрещены)', () => {
    expect(
      checkAbsenceTime({
        startDate: '2026-12-10',
        endDate: '2026-12-11',
        startTime: '15:00',
        endTime: '17:00',
      }),
    ).toBe('time_multi_day');
    expect(
      checkAbsenceTime({
        startDate: '2026-12-10',
        endDate: null,
        startTime: '15:00',
        endTime: '17:00',
      }),
    ).toBe('time_multi_day');
  });

  it('формат времени — только 24 часа с минутами', () => {
    expect(timeSchema.safeParse('09:30').success).toBe(true);
    expect(timeSchema.safeParse('23:59').success).toBe(true);
    expect(timeSchema.safeParse('1700').success).toBe(false);
    expect(timeSchema.safeParse('24:00').success).toBe(false);
    expect(timeSchema.safeParse('9:5').success).toBe(false);
  });
});
