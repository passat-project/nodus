import { describe, expect, it, vi } from 'vitest';

import { buildRateLimitKey, normalizeRateLimitIp } from './rate-limit-key.js';

describe('buildRateLimitKey (#1431, W17-15)', () => {
  it('всегда использует IP для /api/v1/auth/*, /api/v1/invitations/* и /api/v1/password-resets/* даже с валидным JWT', async () => {
    const verify = vi.fn(async () => ({ sub: 'user-1' }));
    for (const url of [
      '/api/v1/auth/refresh?foo=1',
      '/api/v1/invitations/tok-123/accept',
      '/api/v1/password-resets/tok-456',
      // W17-15: обход через percent-encoding, фрагмент и absolute-form закрыт.
      '/api/v1/%61uth/login',
      '/api/v1/%70assword-resets/request#%',
      '/api/v1/%69nvitations/tok-123',
      'http://nodus.internal/api/v1/auth/login',
      '//api/v1/auth/login',
    ]) {
      const key = await buildRateLimitKey(
        { url, headers: { authorization: 'Bearer valid-token' }, ip: '10.0.0.5' },
        verify,
      );
      expect(key, `для ${url}`).toBe('ip:10.0.0.5');
    }
    expect(verify).not.toHaveBeenCalled();
  });

  it('распознаёт IP-only маршрут по routeOptions.url до декодирования сырого url', async () => {
    const verify = vi.fn(async () => ({ sub: 'user-1' }));
    const key = await buildRateLimitKey(
      {
        url: '/raw-unmatched',
        routeOptions: { url: '/api/v1/auth/login' },
        headers: { authorization: 'Bearer valid-token' },
        ip: '10.0.0.5',
      },
      verify,
    );
    expect(key).toBe('ip:10.0.0.5');
    expect(verify).not.toHaveBeenCalled();
  });

  it('нормализует IPv6 к подсети /64 и разворачивает IPv4-mapped адреса (W17-15)', () => {
    expect(normalizeRateLimitIp('::ffff:192.168.1.42')).toBe('192.168.1.42');
    const ipA = normalizeRateLimitIp('2001:db8:abcd:0012::1');
    const ipB = normalizeRateLimitIp('2001:db8:abcd:0012:ffff:ffff:ffff:fffe');
    expect(ipA).toBe(ipB);
    expect(normalizeRateLimitIp('10.0.0.5')).toBe('10.0.0.5');
  });

  it('использует верифицированный userId для защищённых маршрутов API', async () => {
    const verify = vi.fn(async () => ({ sub: 'user-42' }));
    const key = await buildRateLimitKey(
      {
        url: '/api/v1/tasks?limit=20',
        headers: { authorization: 'Bearer ok-token' },
        ip: '10.0.0.5',
      },
      verify,
    );
    expect(key).toBe('user:user-42');
    expect(verify).toHaveBeenCalledWith('ok-token');
  });

  it('падает в IP-бакет при невалидном, отозванном или отсутствующем токене', async () => {
    const verify = vi.fn(async () => {
      throw new Error('revoked');
    });
    expect(
      await buildRateLimitKey(
        {
          url: '/api/v1/tasks',
          headers: { authorization: 'Bearer bad' },
          ip: '::ffff:10.0.0.9',
        },
        verify,
      ),
    ).toBe('ip:10.0.0.9');
    expect(
      await buildRateLimitKey({ url: '/api/v1/tasks', headers: {}, ip: '10.0.0.9' }, verify),
    ).toBe('ip:10.0.0.9');
  });
});
