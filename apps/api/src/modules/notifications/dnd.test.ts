import { describe, expect, it } from 'vitest';

import { isDndActive } from './dnd.js';

/** #1142: окно «Не беспокоить» на сервере — те же границы, что у клиента. */
const settings = (start: string, end: string, enabled = true) => ({
  dndEnabled: enabled,
  dndStart: start,
  dndEnd: end,
});

const at = (iso: string) => new Date(iso);

describe('isDndActive', () => {
  it('выключенный DND — тишины нет', () => {
    expect(isDndActive(settings('00:00', '23:59', false), at('2026-12-01T12:00:00Z'), 'UTC')).toBe(
      false,
    );
  });

  it('дневное окно: начало включительно, конец — нет', () => {
    expect(isDndActive(settings('09:00', '18:00'), at('2026-12-01T09:00:00Z'), 'UTC')).toBe(true);
    expect(isDndActive(settings('09:00', '18:00'), at('2026-12-01T17:59:00Z'), 'UTC')).toBe(true);
    expect(isDndActive(settings('09:00', '18:00'), at('2026-12-01T18:00:00Z'), 'UTC')).toBe(false);
    expect(isDndActive(settings('09:00', '18:00'), at('2026-12-01T08:59:00Z'), 'UTC')).toBe(false);
  });

  it('ночное окно через полночь', () => {
    expect(isDndActive(settings('22:00', '08:00'), at('2026-12-01T23:30:00Z'), 'UTC')).toBe(true);
    expect(isDndActive(settings('22:00', '08:00'), at('2026-12-01T07:59:00Z'), 'UTC')).toBe(true);
    expect(isDndActive(settings('22:00', '08:00'), at('2026-12-01T08:00:00Z'), 'UTC')).toBe(false);
    expect(isDndActive(settings('22:00', '08:00'), at('2026-12-01T12:00:00Z'), 'UTC')).toBe(false);
  });

  it('время считается по поясу компании, не по UTC', () => {
    // 20:30 UTC = 23:30 в Минске — ночное окно уже действует.
    const moment = at('2026-12-01T20:30:00Z');
    expect(isDndActive(settings('22:00', '08:00'), moment, 'Europe/Minsk')).toBe(true);
    expect(isDndActive(settings('22:00', '08:00'), moment, 'UTC')).toBe(false);
  });

  it('битое время или пустое окно — не тишина', () => {
    expect(isDndActive(settings('99:99', '08:00'), at('2026-12-01T23:00:00Z'), 'UTC')).toBe(false);
    expect(isDndActive(settings('00:00', '00:00'), at('2026-12-01T00:00:00Z'), 'UTC')).toBe(false);
  });
});
