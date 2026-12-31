import { describe, expect, it } from 'vitest';

import { formatPauseUntil, tomorrowMorningIso } from './notification-settings-panel.js';

describe('formatPauseUntil и tomorrowMorningIso (#2021, #2078)', () => {
  it('сегодня — только время, другой день текущего года — ДД.ММ, ЧЧ:ММ, другой год — ДД.ММ.ГГГГ, ЧЧ:ММ', () => {
    const dec31 = new Date(2026, 11, 31, 17, 0);
    const sameDay = new Date(2026, 11, 31, 19, 0).toISOString();
    expect(formatPauseUntil(sameDay, dec31)).toBe('19:00');

    const dec15 = new Date(2026, 11, 15, 17, 0);
    const nextDaySameYear = tomorrowMorningIso(dec15);
    expect(formatPauseUntil(nextDaySameYear, dec15)).toBe('16.12, 09:00');

    // Стык годов: 31 декабря «До завтра» → 01.01.2027 09:00 с явным годом.
    const nextDayNextYear = tomorrowMorningIso(dec31);
    expect(formatPauseUntil(nextDayNextYear, dec31)).toBe('01.01.2027, 09:00');

    expect(formatPauseUntil('not-a-date', dec31)).toBe('');
  });
});
