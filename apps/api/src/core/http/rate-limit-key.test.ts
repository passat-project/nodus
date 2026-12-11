import { describe, expect, it, vi } from 'vitest';

import { buildRateLimitKey } from './rate-limit-key.js';

describe('buildRateLimitKey (#1431)', () => {
  it('всегда использует IP для маршрутов /api/v1/auth/* даже при наличии валидного JWT', async () => {
    const verify = vi.fn(async () => ({ sub: 'user-1' }));
    const key = await buildRateLimitKey(
      {
        url: '/api/v1/auth/refresh?foo=1',
        headers: { authorization: 'Bearer valid-token' },
        ip: '10.0.0.5',
      },
      verify,
    );
    expect(key).toBe('ip:10.0.0.5');
    expect(verify).not.toHaveBeenCalled();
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

  it('падает в IP-бакет при невалидном или отсутствующем токене', async () => {
    const verify = vi.fn(async () => {
      throw new Error('invalid');
    });
    expect(
      await buildRateLimitKey(
        {
          url: '/api/v1/tasks',
          headers: { authorization: 'Bearer bad' },
          ip: '10.0.0.9',
        },
        verify,
      ),
    ).toBe('ip:10.0.0.9');
    expect(
      await buildRateLimitKey({ url: '/api/v1/tasks', headers: {}, ip: '10.0.0.9' }, verify),
    ).toBe('ip:10.0.0.9');
  });
});
