import { describe, expect, it } from 'vitest';

import {
  companyDate,
  companyDayEnd,
  companyDateTimeRu,
  companyDateTimeWithYearRu,
  companyDayBounds,
  companyMinutes,
  companyTimeZone,
  companyYear,
  DEFAULT_COMPANY_TIMEZONE,
} from './company-time.js';

describe('company-time (#55, F7)', () => {
  it('граница года — по Минску, а не по UTC', () => {
    // 31.12.2026 23:30 UTC = 01.01.2027 02:30 в Минске (UTC+3).
    const at = new Date('2026-12-31T23:30:00.000Z');
    expect(companyYear(at, 'Europe/Minsk')).toBe(2027);
    expect(companyYear(at, 'UTC')).toBe(2026);
  });

  it('дата регистрации — день Минска', () => {
    expect(companyDate(new Date('2026-12-31T23:30:00.000Z'), 'Europe/Minsk')).toBe('2027-01-01');
    expect(companyDate(new Date('2026-10-27T08:00:00.000Z'), 'Europe/Minsk')).toBe('2026-10-27');
  });

  it('дата/время человеком — без сдвига на день у вечерних сроков и с годом для другого года (#996, #2078)', () => {
    const now2026 = new Date('2026-12-01T10:00:00.000Z');
    // 5 декабря 00:00 в Минске = 4 декабря 21:00 UTC: в UTC дата была бы 4-м.
    expect(companyDateTimeRu(new Date('2026-12-04T21:00:00.000Z'), 'Europe/Minsk', now2026)).toBe(
      '5 декабря, 00:00',
    );
    expect(companyDateTimeRu(new Date('2026-12-05T14:00:00.000Z'), 'Europe/Minsk', now2026)).toBe(
      '5 декабря, 17:00',
    );
    // Стык годов по Минску: 31.12.2026 22:30 UTC = 01.01.2027 01:30 в Минске — год виден.
    expect(companyDateTimeRu(new Date('2026-12-31T22:30:00.000Z'), 'Europe/Minsk', now2026)).toBe(
      '01.01.2027, 01:30',
    );
    // В UTC это ещё 31 декабря 2026 — тот же год, без года.
    expect(companyDateTimeRu(new Date('2026-12-31T22:30:00.000Z'), 'UTC', now2026)).toBe(
      '31 декабря, 22:30',
    );
    // Прошлый год тоже выводится с годом.
    expect(companyDateTimeRu(new Date('2024-05-17T14:00:00.000Z'), 'Europe/Minsk', now2026)).toBe(
      '17.05.2024, 17:00',
    );
  });

  it('дата/время с годом — корректно переходит через стык года по Минску (#991)', () => {
    // 31.12.2026 22:30 UTC = 01.01.2027 01:30 в Минске (UTC+3).
    expect(companyDateTimeWithYearRu(new Date('2026-12-31T22:30:00.000Z'), 'Europe/Minsk')).toBe(
      '1 января 2027 г., 01:30',
    );
    expect(companyDateTimeWithYearRu(new Date('2026-12-31T22:30:00.000Z'), 'UTC')).toBe(
      '31 декабря 2026 г., 22:30',
    );
  });

  it('минуты суток — по поясу компании (окно DND, #1142)', () => {
    // 20:30 UTC = 23:30 в Минске.
    const at = new Date('2026-12-01T20:30:00.000Z');
    expect(companyMinutes(at, 'Europe/Minsk')).toBe(23 * 60 + 30);
    expect(companyMinutes(at, 'UTC')).toBe(20 * 60 + 30);
  });

  it('границы суток считаются по поясу компании — ночные правки в Минске остаются в своём дне', () => {
    const minsk = companyDayBounds('2026-12-02', '2026-12-02', 'Europe/Minsk');
    expect(minsk.from.toISOString()).toBe('2026-12-01T21:00:00.000Z');
    expect(minsk.to.toISOString()).toBe('2026-12-02T20:59:59.999Z');

    const utc = companyDayBounds('2026-12-02', '2026-12-05', 'UTC');
    expect(utc.from.toISOString()).toBe('2026-12-02T00:00:00.000Z');
    expect(utc.to.toISOString()).toBe('2026-12-05T23:59:59.999Z');
  });

  it('пояс по умолчанию — Europe/Minsk, env переопределяет', () => {
    expect(companyTimeZone({})).toBe(DEFAULT_COMPANY_TIMEZONE);
    expect(companyTimeZone({ COMPANY_TIMEZONE: ' ' })).toBe(DEFAULT_COMPANY_TIMEZONE);
    expect(companyTimeZone({ COMPANY_TIMEZONE: 'UTC' })).toBe('UTC');
  });
});

describe('companyDayEnd (#463)', () => {
  it('конец дня по Минску — 20:59:59.999 UTC', () => {
    expect(companyDayEnd('2026-12-17', 'Europe/Minsk')).toBe('2026-12-17T20:59:59.999Z');
  });
  it('UTC — 23:59:59.999', () => {
    expect(companyDayEnd('2026-12-17', 'UTC')).toBe('2026-12-17T23:59:59.999Z');
  });
});
