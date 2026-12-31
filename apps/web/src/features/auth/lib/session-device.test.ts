import { describe, expect, it } from 'vitest';
import { ui } from '@nodus/contracts';

import { formatSessionStartedAt, parseSessionDevice } from './session-device.js';

describe('parseSessionDevice и formatSessionStartedAt (#2060)', () => {
  it('распознаёт браузер, ОС, мобильные устройства, Nodus Desktop и краевые UA', () => {
    expect(parseSessionDevice('Mozilla/5.0 (Windows NT 10.0) Chrome/131.0 Safari/537.36')).toEqual({
      title: 'Chrome · Windows',
      kind: 'desktop',
    });
    expect(parseSessionDevice('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Safari/605.1.15')).toEqual({
      title: 'Safari · iPhone',
      kind: 'mobile',
    });
    expect(parseSessionDevice('Mozilla/5.0 (Macintosh; Mac OS X) Edg/131.0')).toEqual({
      title: 'Edge · macOS',
      kind: 'desktop',
    });
    expect(parseSessionDevice('Mozilla/5.0 (Linux; Android 14) YaBrowser/24.1')).toEqual({
      title: 'Яндекс Браузер · Android',
      kind: 'mobile',
    });
    expect(parseSessionDevice('OPR/110.0')).toEqual({ title: 'Opera', kind: 'desktop' });
    expect(parseSessionDevice('CustomClient (Linux)')).toEqual({ title: 'Linux', kind: 'desktop' });
    expect(parseSessionDevice('NodusDesktop/0.40 (Windows NT 10.0)')).toEqual({
      title: 'Nodus Desktop · Windows',
      kind: 'desktop',
    });
    expect(parseSessionDevice('curl/8.5')).toEqual({
      title: ui.auth.securitySessionUnknownDevice,
      kind: 'unknown',
    });
    expect(parseSessionDevice(null)).toEqual({
      title: ui.auth.securitySessionUnknownDevice,
      kind: 'unknown',
    });
  });

  it('форматирует дату начала сессии без года в текущем году и с годом в другом году (#2078)', () => {
    const now2026 = new Date(2026, 11, 31, 12, 0);
    expect(formatSessionStartedAt('not-a-date', now2026)).toBe('not-a-date');
    expect(formatSessionStartedAt(new Date(2026, 11, 12, 14, 0).toISOString(), now2026)).toBe(
      '12.12, 14:00',
    );
    expect(formatSessionStartedAt(new Date(2025, 11, 12, 14, 0).toISOString(), now2026)).toBe(
      '12.12.2025, 14:00',
    );
  });
});
