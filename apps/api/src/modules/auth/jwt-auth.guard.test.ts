import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { DomainException } from '../../core/errors/domain-exception.js';
import {
  createEmptySecuritySlot,
  RequestSecurityContext,
} from '../../core/http/request-security-context.js';
import { REQUEST_VERIFIED_TOKEN_KEY } from '../../core/http/verified-token-cache.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';

function makeContext(authorization?: string) {
  const request: Record<string, unknown> = { headers: { authorization } };
  return {
    request,
    context: {
      getHandler: () => undefined,
      getClass: () => undefined,
      switchToHttp: () => ({ getRequest: () => request }),
    } as never,
  };
}

function makeGuard(revoked: boolean) {
  const tokenService = {
    verifyAccessToken: vi.fn(async () => ({
      sub: 'u1',
      email: 'u1@nodus.by',
      displayName: 'Сотрудник',
      permissions: [],
      sid: 's1',
      iat: 1000,
    })),
  };
  const reflector = { getAllAndOverride: vi.fn(() => false) };
  const revokedUsers = { isRevoked: vi.fn(async () => revoked) };
  return {
    guard: new JwtAuthGuard(tokenService as never, reflector as never, revokedUsers as never),
    tokenService,
    revokedUsers,
  };
}

/** Стоп-лист уволенных в глобальном guard (#333). */
describe('JwtAuthGuard', () => {
  it('валидный токен уволенного (выдан до деактивации) → UNAUTHENTICATED', async () => {
    const { guard, revokedUsers } = makeGuard(true);
    await expect(guard.canActivate(makeContext('Bearer t').context)).rejects.toMatchObject({
      code: ErrorCode.UNAUTHENTICATED,
    });
    expect(revokedUsers.isRevoked).toHaveBeenCalledWith('u1', 1000, 's1');
  });

  it('не отозван → пропуск, AuthUser в request', async () => {
    const { guard } = makeGuard(false);
    const { context, request } = makeContext('Bearer t');
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(Object.values(request).some((v) => (v as { id?: string })?.id === 'u1')).toBe(true);
  });

  it('переиспользует кэш REQUEST_VERIFIED_TOKEN_KEY от onRequest без повторного verify/isRevoked', async () => {
    const { guard, tokenService, revokedUsers } = makeGuard(false);
    const { context, request } = makeContext('Bearer cached-tok');
    request[REQUEST_VERIFIED_TOKEN_KEY as unknown as string] = {
      token: 'cached-tok',
      payload: {
        sub: 'u-cached',
        email: 'c@nodus.by',
        displayName: 'Кэш',
        permissions: [],
        iat: 2000,
      },
    };
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(tokenService.verifyAccessToken).not.toHaveBeenCalled();
    expect(revokedUsers.isRevoked).not.toHaveBeenCalled();
  });

  it('невалидный или просроченный токен (verifyAccessToken бросает ошибку) → UNAUTHENTICATED', async () => {
    const { guard, tokenService } = makeGuard(false);
    tokenService.verifyAccessToken.mockRejectedValueOnce(new Error('jwt expired'));
    await expect(guard.canActivate(makeContext('Bearer expired').context)).rejects.toMatchObject({
      code: ErrorCode.UNAUTHENTICATED,
    });
  });

  it('adm-токен из кэша REQUEST_VERIFIED_TOKEN_KEY всё равно проверяется через AdminModeService и заполняет RequestSecurityContext (#2018)', async () => {
    const tokenService = { verifyAccessToken: vi.fn() };
    const reflector = { getAllAndOverride: vi.fn(() => false) };
    const revokedUsers = { isRevoked: vi.fn(async () => false) };
    const adminModeService = { verifyActiveAdminToken: vi.fn(async () => undefined) };
    const guard = new JwtAuthGuard(
      tokenService as never,
      reflector as never,
      revokedUsers as never,
      adminModeService as never,
    );
    const { context, request } = makeContext('Bearer adm-tok');
    request.ip = '172.16.9.10';
    const admExp = Math.floor(Date.now() / 1000) + 1800;
    request[REQUEST_VERIFIED_TOKEN_KEY as unknown as string] = {
      token: 'adm-tok',
      payload: {
        sub: 'u-adm',
        email: 'adm@nodus.by',
        displayName: 'Админ',
        permissions: ['core.admin'],
        sid: '00000000-0000-4000-8000-000000000010',
        iat: 2000,
        adm: true,
        admExp,
        admSup: true,
      },
    };

    const slot = createEmptySecuritySlot();
    await RequestSecurityContext.run(slot, async () => {
      await expect(guard.canActivate(context)).resolves.toBe(true);
      expect(RequestSecurityContext.current()).toEqual({
        userId: 'u-adm',
        sessionId: '00000000-0000-4000-8000-000000000010',
        adminMode: true,
        supervision: true,
        adminModeUntil: new Date(admExp * 1000),
        clientIp: null,
      });
    });
    expect(adminModeService.verifyActiveAdminToken).toHaveBeenCalledTimes(1);

    // При провале проверки adm-токена пробрасывает AUTH_ADMIN_MODE_EXPIRED.
    adminModeService.verifyActiveAdminToken.mockRejectedValueOnce(
      new DomainException(ErrorCode.AUTH_ADMIN_MODE_EXPIRED, 'Admin mode expired'),
    );
    await expect(guard.canActivate(context)).rejects.toMatchObject({
      code: ErrorCode.AUTH_ADMIN_MODE_EXPIRED,
    });
  });
});
