import { ErrorCode, Permission, SystemRole } from '@nodus/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AdminModeConfig } from './admin-mode.config.js';
import { AdminModeService } from './admin-mode.service.js';

const SID = '11111111-1111-4111-8111-111111111111';
const USER_SUPER = '22222222-2222-4222-8222-222222222222';

/** Security-сценарии режима администратора (#2018): fail-closed CIDR, TOCTOU и отзыв роли. */
describe('AdminModeService security (#2018)', () => {
  const prevCidrs = process.env.ADMIN_ALLOWED_CIDRS;
  const prevSup = process.env.ADMIN_SUPERVISION_EMAILS;

  beforeEach(() => {
    process.env.ADMIN_ALLOWED_CIDRS = '172.16.0.0/12,10.0.0.0/8';
    process.env.ADMIN_SUPERVISION_EMAILS = 'boss@company.by';
  });

  afterEach(() => {
    process.env.ADMIN_ALLOWED_CIDRS = prevCidrs;
    process.env.ADMIN_SUPERVISION_EMAILS = prevSup;
  });

  function setup(
    roles: { id: string; code: string }[] = [{ id: 'r-admin', code: SystemRole.ADMIN }],
  ) {
    const config = new AdminModeConfig({ setContext: vi.fn(), warn: vi.fn() } as never);
    const authRepository = {
      findSessionById: vi.fn().mockResolvedValue({
        id: SID,
        userId: USER_SUPER,
        revokedAt: null,
        expiresAt: new Date(Date.now() + 86_400_000),
      }),
      findProfileById: vi
        .fn()
        .mockResolvedValue({ id: USER_SUPER, email: 'boss@company.by', status: 'active' }),
      findCredentialsByEmail: vi.fn().mockResolvedValue({
        id: USER_SUPER,
        email: 'boss@company.by',
        passwordHash: 'hash',
        status: 'active',
      }),
      elevateSessionAdminMode: vi.fn().mockResolvedValue(true),
      clearSessionAdminElevatedUntilIfSet: vi.fn().mockResolvedValue(true),
    };
    const identityLoader = { load: vi.fn() };
    const passwordService = { verify: vi.fn().mockResolvedValue(true) };
    const tokenService = {
      config: { accessTtlSeconds: 900 },
      effectiveAccessTtlSeconds: vi.fn().mockReturnValue(900),
      signAccessToken: vi.fn().mockResolvedValue('jwt'),
    };
    const loginThrottle = {
      isLocked: vi.fn().mockResolvedValue(false),
      recordFailure: vi.fn().mockResolvedValue(undefined),
      reset: vi.fn().mockResolvedValue(undefined),
    };
    const audit = { append: vi.fn().mockResolvedValue(undefined) };
    const membership = { effectiveRoles: vi.fn().mockResolvedValue(roles) };
    const revokedUsers = {
      setAdminModeOff: vi.fn().mockResolvedValue(undefined),
      setAdminModeExp: vi.fn().mockResolvedValue(undefined),
      isAdminSessionValid: vi.fn().mockResolvedValue({ valid: true, alreadyOff: false }),
    };
    const service = new AdminModeService(
      config,
      authRepository as never,
      identityLoader as never,
      passwordService as never,
      tokenService as never,
      loginThrottle as never,
      audit as never,
      membership as never,
      revokedUsers as never,
    );
    return { service, authRepository, identityLoader, audit, revokedUsers };
  }

  it('в production пустой ADMIN_ALLOWED_CIDRS работает fail-closed, а запятые без CIDR падают при старте', () => {
    const prevEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      process.env.ADMIN_ALLOWED_CIDRS = '';
      const cfg = new AdminModeConfig({ setContext: vi.fn(), warn: vi.fn() } as never);
      expect(cfg.isIpAllowed('172.16.9.5')).toBe(false);

      process.env.ADMIN_ALLOWED_CIDRS = ' , , ';
      expect(() => new AdminModeConfig({ setContext: vi.fn(), warn: vi.fn() } as never)).toThrow(
        /ADMIN_ALLOWED_CIDRS/,
      );
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
  });

  it('verifyActiveAdminToken при снятии роли admin гасит сессию и бросает 401 AUTH_ADMIN_MODE_EXPIRED', async () => {
    const { service, authRepository, revokedUsers, audit } = setup([
      { id: 'r-emp', code: 'employee' },
    ]);
    await expect(
      service.verifyActiveAdminToken(
        {
          sub: USER_SUPER,
          email: 'boss@company.by',
          sid: SID,
          iat: Math.floor(Date.now() / 1000),
          adm: true,
          admExp: Math.floor(Date.now() / 1000) + 1800,
          admSup: true,
        },
        '172.16.9.5',
        'UA',
      ),
    ).rejects.toMatchObject({ code: ErrorCode.AUTH_ADMIN_MODE_EXPIRED });
    expect(revokedUsers.setAdminModeOff).toHaveBeenCalledWith(SID);
    expect(authRepository.clearSessionAdminElevatedUntilIfSet).toHaveBeenCalledWith(SID);
    expect(audit.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'auth.admin_mode_expired',
        details: { reason: 'role_revoked' },
      }),
    );
  });

  it('TOCTOU в enable: если роль admin снята во время argon2.verify, сессия не повышается', async () => {
    const env = setup();
    env.identityLoader.load.mockResolvedValueOnce({
      id: USER_SUPER,
      email: 'boss@company.by',
      displayName: 'Админ',
      status: 'active',
      canElevateAdmin: false,
      permissions: [Permission.DIRECTORY_READ],
    });
    await expect(
      env.service.enable(USER_SUPER, SID, 'Pass!12345678', '172.16.9.5', 'UA'),
    ).rejects.toMatchObject({ code: ErrorCode.AUTH_ADMIN_MODE_FORBIDDEN });
    expect(env.authRepository.elevateSessionAdminMode).not.toHaveBeenCalled();
    expect(env.revokedUsers.setAdminModeExp).not.toHaveBeenCalled();
  });
});
