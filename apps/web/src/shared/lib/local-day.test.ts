import { describe, expect, it } from 'vitest';

import { localIsoDay } from './local-day.js';

describe('localIsoDay — локальный день момента (#782)', () => {
  it('00:30 местного — свой день, а не вчерашний UTC', () => {
    const local = new Date(2026, 9, 25, 0, 30);
    expect(localIsoDay(local.toISOString())).toBe('2026-10-25');
    expect(localIsoDay(local)).toBe('2026-10-25');
  });

  it('битая дата — null', () => {
    expect(localIsoDay('не дата')).toBeNull();
  });
});
