import type { AuthUser } from '@nodus/contracts';
import type { PinoLogger } from 'nestjs-pino';
import { describe, expect, it, vi } from 'vitest';

import { RumController, sanitizeRumRouteForLog } from './rum.controller.js';

const USER: AuthUser = {
  id: 'user-1',
  email: 'u1@nodus.by',
  displayName: 'Иван Петров',
  permissions: [],
};

describe('RumController', () => {
  it('пишет структурированные записи web_rum_metric в pino-лог', () => {
    const logger = { setContext: vi.fn(), info: vi.fn() } as unknown as PinoLogger;
    const controller = new RumController(logger);

    controller.ingestRum(USER, {
      metrics: [
        {
          name: 'INP',
          value: 245.678,
          rating: 'needs-improvement',
          route: '/tasks/:id',
          target: 'button#save',
        },
        { name: 'LCP', value: 3100, rating: 'needs-improvement', route: '/chat' },
      ],
    });

    expect(logger.info).toHaveBeenCalledTimes(2);
    expect(logger.info).toHaveBeenNthCalledWith(
      1,
      {
        event: 'web_rum_metric',
        userId: 'user-1',
        metric: 'INP',
        value: 245.68,
        rating: 'needs-improvement',
        route: '/tasks/:id',
        target: 'button#save',
      },
      expect.any(String),
    );
  });

  it('ограничивает флуд батчей на одного пользователя (30/мин)', () => {
    const logger = { setContext: vi.fn(), info: vi.fn() } as unknown as PinoLogger;
    const controller = new RumController(logger);
    const batch = {
      metrics: [
        { name: 'INP' as const, value: 250, rating: 'needs-improvement' as const, route: '/chat' },
      ],
    };

    for (let i = 0; i < 40; i += 1) {
      controller.ingestRum(USER, batch);
    }

    expect(logger.info).toHaveBeenCalledTimes(30);
  });

  it('маскирует одноразовые токены приглашения/сброса и длинные сегменты в маршруте перед логированием', () => {
    const logger = { setContext: vi.fn(), info: vi.fn() } as unknown as PinoLogger;
    const controller = new RumController(logger);

    expect(sanitizeRumRouteForLog('/invite/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcd')).toBe(
      '/invite/:token',
    );
    expect(sanitizeRumRouteForLog('/reset/short-token')).toBe('/reset/:token');
    expect(sanitizeRumRouteForLog('//invite/short:tok')).toBe('//invite/:token');
    expect(sanitizeRumRouteForLog('/api/v1/invitations/short-tok/accept')).toBe(
      '/api/v1/invitations/:token/accept',
    );
    expect(sanitizeRumRouteForLog('/custom/AbCdEfGhIjKlMnOpQrStUvWxYz0123')).toBe('/custom/:token');

    controller.ingestRum(USER, {
      metrics: [
        {
          name: 'INP',
          value: 280,
          rating: 'needs-improvement',
          route: '/invite/SecretToken123456789012345678901234',
        },
      ],
    });
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ route: '/invite/:token' }),
      expect.any(String),
    );
  });
});
