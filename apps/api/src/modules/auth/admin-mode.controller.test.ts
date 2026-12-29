import type { FastifyRequest } from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@nodus/contracts';

import { AdminModeController } from './admin-mode.controller.js';
import { REQUEST_SESSION_ID_KEY } from './jwt-auth.guard.js';

/** Проверяет делегирование контроллера временного режима администратора и извлечение `sid` (#2018). */
describe('AdminModeController', () => {
  const user = { id: 'user-1', email: 'a@nodus.local' } as unknown as AuthUser;

  function makeController() {
    const adminModeService = {
      enable: vi.fn(async () => ({ active: true, expiresAt: '2026-12-29T12:00:00.000Z' })),
      disable: vi.fn(async () => ({ active: false, expiresAt: null })),
    };
    const tokenService = {
      config: { refreshCookieName: 'nodus_refresh' },
      parseRefreshCookie: vi.fn((raw?: string) =>
        raw === 'valid-cookie' ? { sessionId: 'sid-cookie' } : null,
      ),
    };
    const controller = new AdminModeController(adminModeService as never, tokenService as never);
    return { controller, adminModeService, tokenService };
  }

  it('enableAdminMode берёт sid из REQUEST_SESSION_ID_KEY (в нижнем регистре)', async () => {
    const { controller, adminModeService } = makeController();
    const request = {
      ip: '10.0.0.5',
      headers: { 'user-agent': 'NodusDesktop/1.0' },
      cookies: {},
      [REQUEST_SESSION_ID_KEY]: 'SID-UPPER',
    } as unknown as FastifyRequest;

    await controller.enableAdminMode(user, { password: 'secret' }, request);
    expect(adminModeService.enable).toHaveBeenCalledWith(
      'user-1',
      'sid-upper',
      'secret',
      '10.0.0.5',
      'NodusDesktop/1.0',
    );
  });

  it('disableAdminMode падает на sid из refresh-cookie или null при его отсутствии', async () => {
    const { controller, adminModeService } = makeController();
    const withCookie = {
      ip: '127.0.0.1',
      headers: {},
      cookies: { nodus_refresh: 'valid-cookie' },
    } as unknown as FastifyRequest;

    await controller.disableAdminMode(user, withCookie);
    expect(adminModeService.disable).toHaveBeenCalledWith(
      'user-1',
      'sid-cookie',
      '127.0.0.1',
      null,
    );

    const withoutSid = {
      ip: '127.0.0.1',
      headers: {},
      cookies: {},
    } as unknown as FastifyRequest;
    await controller.disableAdminMode(user, withoutSid);
    expect(adminModeService.disable).toHaveBeenLastCalledWith('user-1', null, '127.0.0.1', null);
  });
});
