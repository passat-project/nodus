import { describe, expect, it } from 'vitest';

import {
  companyDate,
  companyMinutesOfDay,
  DEFAULT_COMPANY_TIMEZONE,
  isDateBeforeCompanyToday,
  isoValueToCompanyDay,
} from './company-time.js';

describe('company-time (#437)', () => {
  it('считает «сегодня компании» на границе суток в Europe/Minsk (UTC+3)', () => {
    // 20:59 UTC — в Минске ещё 23:59 17 ноября
    expect(companyDate(new Date('2026-11-17T20:59:59.000Z'), DEFAULT_COMPANY_TIMEZONE)).toBe(
      '2026-11-17',
    );
    // 21:00 UTC — в Минске уже 00:00 18 ноября
    expect(companyDate(new Date('2026-11-17T21:00:00.000Z'), DEFAULT_COMPANY_TIMEZONE)).toBe(
      '2026-11-18',
    );
  });

  it('учитывает смену часового пояса аргументом', () => {
    const moment = new Date('2026-11-17T22:30:00.000Z');
    expect(companyDate(moment, 'UTC')).toBe('2026-11-17');
    expect(companyDate(moment, 'Europe/Minsk')).toBe('2026-11-18');
  });

  it('isDateBeforeCompanyToday отсекает вчерашнюю дату на границе суток Минска', () => {
    // В 21:30 UTC в Минске уже 18 ноября — 17 ноября считается прошлым
    const afterMinskMidnight = new Date('2026-11-17T21:30:00.000Z');
    expect(isDateBeforeCompanyToday('2026-11-17', afterMinskMidnight, 'Europe/Minsk')).toBe(true);
    expect(isDateBeforeCompanyToday('2026-11-18', afterMinskMidnight, 'Europe/Minsk')).toBe(false);
    expect(isDateBeforeCompanyToday('2026-11-19', afterMinskMidnight, 'Europe/Minsk')).toBe(false);
    // В UTC в этот же момент ещё 17 ноября
    expect(isDateBeforeCompanyToday('2026-11-17', afterMinskMidnight, 'UTC')).toBe(false);
  });

  it('isoValueToCompanyDay переводит дату-время в день по поясу компании и отбрасывает мусор', () => {
    expect(isoValueToCompanyDay('2026-11-17', 'Europe/Minsk')).toBe('2026-11-17');
    expect(isoValueToCompanyDay('2026-11-17T22:00:00.000Z', 'Europe/Minsk')).toBe('2026-11-18');
    expect(isoValueToCompanyDay('not-a-date', 'Europe/Minsk')).toBeNull();
  });

  it('companyMinutesOfDay считает минуты суток в поясе компании и откатывается при невалидной TZ', () => {
    // 19:30 UTC → 22:30 в Europe/Minsk (1350 минут)
    const at = new Date('2026-11-17T19:30:00.000Z');
    expect(companyMinutesOfDay(at, 'Europe/Minsk')).toBe(22 * 60 + 30);
    expect(companyMinutesOfDay(at, 'UTC')).toBe(19 * 60 + 30);
    expect(companyMinutesOfDay(at, 'Invalid/Timezone')).toBe(22 * 60 + 30);
  });
});
