import { describe, expect, it } from 'vitest';

import { companyDayKey, isSameCompanyDay } from './assistant-day.js';

describe('assistant-day: календарь компании Europe/Minsk (#1489)', () => {
  it('граница дня считается по Минску, а не по локальной TZ', () => {
    // 22:30 UTC 13.12 = 01:30 14.12 по Минску (UTC+3).
    expect(companyDayKey('2026-12-13T22:30:00.000Z')).toBe('2026-12-14');
    expect(companyDayKey('2026-12-13T20:59:00.000Z')).toBe('2026-12-13');
  });

  it('isSameCompanyDay сравнивает календарные дни', () => {
    expect(isSameCompanyDay('2026-12-13T22:30:00.000Z', '2026-12-14T08:00:00.000Z')).toBe(true);
    expect(isSameCompanyDay('2026-12-13T20:59:00.000Z', '2026-12-14T08:00:00.000Z')).toBe(false);
  });
});
