import { ErrorCode, Permission, SystemRole } from '@nodus/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DomainException } from '../../core/errors/domain-exception.js';
import { AdminModeConfig } from './admin-mode.config.js';
import { AdminModeService } from './admin-mode.service.js';
import type { SessionRow } from './auth.repository.js';

const SID = '11111111-1111-4111-8111-111111111111';
const USER_SUPER = '22222222-2222-4222-8222-222222222222';
const USER_ADMIN = '33333333-3333-4333-8333-333333333333';

function makeSession(overrides: Partial<SessionRow> = {}): SessionRow {
  return {
    id: SID,
    userId: USER_SUPER,
    refreshTokenHash: 'h1',
    previousRefreshTokenHash: null,
    userAgent: 'NodusDesktop',
    ip: '172.16.9.5',
    expiresAt: new Date(Date.now() + 86_400_000),
    revokedAt: null,
    adminElevatedUntil: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

describe('AdminModeService (#2018)', () => {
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

  function setup(opts?: {
    email?: string;
    userId?: string;
    roles?: { id: string; code: string }[];
    passwordOk?: boolean;
    throttled?: boolean;
    adminOff?: boolean;
    session?: SessionRow | null;
  }) {
    const email = opts?.email ?? 'boss@company.by';
    const userId = opts?.userId ?? USER_SUPER;
    const logger = { setContext: vi.fn(), warn: vi.fn() } as never;
    const config = new AdminModeConfig(logger);
    const session = opts?.session === undefined ? makeSession({ userId }) : opts.session;
    const authRepository = {
      findSessionById: vi.fn().mockResolvedValue(session),
      findProfileById: vi.fn().mockResolvedValue({
        id: userId,
        email,
        displayName: 'Админ',
        status: 'active',
      }),
      findCredentialsByEmail: vi.fn().mockResolvedValue({
        id: userId,
        email,
        passwordHash: 'hash',
        displayName: 'Админ',
        status: 'active',
      }),
      elevateSessionAdminMode: vi.fn().mockResolvedValue(true),
      setSessionAdminElevatedUntil: vi.fn().mockResolvedValue(undefined),
      clearSessionAdminElevatedUntilIfSet: vi.fn().mockResolvedValue(true),
    };
    const identityLoader = {
      load: vi.fn().mockImplementation(async (_uid, _tx, loadOpts) => ({
        id: userId,
        email,
        displayName: 'Админ',
        status: 'active',
        canElevateAdmin: true,
        permissions: loadOpts?.adminMode
          ? loadOpts.supervision
            ? [
                Permission.CORE_ADMIN,
                Permission.PROJECT_VIEW_SECRET,
                Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL,
              ]
            : [Permission.CORE_ADMIN]
          : [Permission.DIRECTORY_READ],
      })),
    };
    const passwordService = { verify: vi.fn().mockResolvedValue(opts?.passwordOk ?? true) };
    const tokenService = {
      config: { accessTtlSeconds: 900 },
      effectiveAccessTtlSeconds: vi.fn().mockReturnValue(900),
      signAccessToken: vi.fn().mockResolvedValue('jwt-token'),
    };
    const loginThrottle = {
      isLocked: vi.fn().mockResolvedValue(opts?.throttled ?? false),
      recordFailure: vi.fn().mockResolvedValue(undefined),
      reset: vi.fn().mockResolvedValue(undefined),
    };
    const audit = { append: vi.fn().mockResolvedValue(undefined) };
    const membership = {
      effectiveRoles: vi
        .fn()
        .mockResolvedValue(opts?.roles ?? [{ id: 'r-admin', code: SystemRole.ADMIN }]),
    };
    const revokedUsers = {
      setAdminModeOff: vi.fn().mockResolvedValue(undefined),
      setAdminModeExp: vi.fn().mockResolvedValue(undefined),
      isAdminSessionValid: vi.fn().mockResolvedValue({
        valid: !(opts?.adminOff ?? false),
        alreadyOff: Boolean(opts?.adminOff),
      }),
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
    return {
      service,
      authRepository,
      identityLoader,
      tokenService,
      loginThrottle,
      audit,
      revokedUsers,
    };
  }

  it('отказывает 403 AUTH_ADMIN_MODE_FORBIDDEN сотруднику без роли admin', async () => {
    const { service } = setup({ roles: [{ id: 'r-emp', code: 'employee' }] });
    await expect(
      service.enable(USER_SUPER, SID, 'Pass!12345678', '172.16.9.5', 'UA'),
    ).rejects.toMatchObject({ code: ErrorCode.AUTH_ADMIN_MODE_FORBIDDEN });
  });

  it('отказывает 403 AUTH_ADMIN_MODE_NETWORK_DENIED при IP вне офиса/VPN и пишет аудит', async () => {
    const { service, audit } = setup();
    await expect(
      service.enable(USER_SUPER, SID, 'Pass!12345678', '203.0.113.10', 'UA'),
    ).rejects.toMatchObject({ code: ErrorCode.AUTH_ADMIN_MODE_NETWORK_DENIED });
    expect(audit.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'auth.admin_mode_failed',
        details: { reason: 'network_denied' },
      }),
    );
  });

  it('при неверном пароле пишет изолированный троттлинг admin-mode:<userId> и 401 AUTH_INVALID_CREDENTIALS', async () => {
    const { service, loginThrottle, audit } = setup({ passwordOk: false });
    await expect(
      service.enable(USER_SUPER, SID, 'wrong', '::ffff:172.16.9.5', 'UA'),
    ).rejects.toMatchObject({ code: ErrorCode.AUTH_INVALID_CREDENTIALS });
    expect(loginThrottle.recordFailure).toHaveBeenCalledWith(`admin-mode:${USER_SUPER}`);
    expect(audit.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'auth.admin_mode_failed',
        details: { reason: 'invalid_password' },
      }),
    );
  });

  it('включает режим админа на 60 мин с супер-надзором для ADMIN_SUPERVISION_EMAILS и без надзора для другого админа', async () => {
    const superEnv = setup({ email: 'boss@company.by', userId: USER_SUPER });
    const resSuper = await superEnv.service.enable(
      USER_SUPER,
      SID,
      'Pass!12345678',
      '::ffff:172.16.9.5',
      'UA',
    );
    expect(resSuper.adminSupervision).toBe(true);
    expect(resSuper.adminModeUntil).toBeTruthy();
    expect(superEnv.authRepository.elevateSessionAdminMode).toHaveBeenCalledWith(
      SID,
      USER_SUPER,
      expect.any(Date),
    );
    expect(superEnv.revokedUsers.setAdminModeExp).toHaveBeenCalledWith(SID, expect.any(Number));

    const regularAdmin = setup({ email: 'sysadmin@company.by', userId: USER_ADMIN });
    const resAdmin = await regularAdmin.service.enable(
      USER_ADMIN,
      SID,
      'Pass!12345678',
      '10.1.2.3',
      'UA',
    );
    expect(resAdmin.adminSupervision).toBe(false);
    expect(regularAdmin.identityLoader.load).toHaveBeenCalledWith(USER_ADMIN, undefined, {
      adminMode: true,
      supervision: false,
    });
  });

  it('disable сбрасывает БД, ставит admin-off:<sid> в Redis и возвращает обычный токен', async () => {
    const { service, authRepository, revokedUsers, audit } = setup();
    const res = await service.disable(USER_SUPER, SID, '172.16.9.5', 'UA');
    expect(res.adminModeUntil).toBeNull();
    expect(res.adminSupervision).toBe(false);
    expect(authRepository.setSessionAdminElevatedUntil).toHaveBeenCalledWith(SID, null);
    expect(revokedUsers.setAdminModeOff).toHaveBeenCalledWith(SID);
    expect(audit.append).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'auth.admin_mode_disabled' }),
    );
  });

  it('verifyActiveAdminToken при отключении VPN (внешний IP) немедленно ставит admin-off и бросает 401 AUTH_ADMIN_MODE_EXPIRED', async () => {
    const { service, revokedUsers, authRepository, audit } = setup();
    const futureExp = Math.floor(Date.now() / 1000) + 1800;
    await expect(
      service.verifyActiveAdminToken(
        {
          sub: USER_SUPER,
          email: 'boss@company.by',
          sid: SID,
          iat: Math.floor(Date.now() / 1000),
          adm: true,
          admExp: futureExp,
          admSup: true,
        },
        '198.51.100.7',
        'UA',
      ),
    ).rejects.toThrow(DomainException);
    expect(revokedUsers.setAdminModeOff).toHaveBeenCalledWith(SID);
    expect(authRepository.clearSessionAdminElevatedUntilIfSet).toHaveBeenCalledWith(SID);
    expect(audit.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'auth.admin_mode_expired',
        details: { reason: 'network_denied' },
      }),
    );
  });

  it('resolveSessionAdminMode сбрасывает режим, если роль admin сняли во время активной сессии', async () => {
    const session = makeSession({
      adminElevatedUntil: new Date(Date.now() + 1_800_000),
    });
    const { service, authRepository, revokedUsers } = setup({ session });
    const resolved = await service.resolveSessionAdminMode(
      session,
      'boss@company.by',
      false,
      '172.16.9.5',
      'UA',
    );
    expect(resolved).toEqual({ adminMode: false, adminModeUntil: null, supervision: false });
    expect(revokedUsers.setAdminModeOff).toHaveBeenCalledWith(SID);
    expect(authRepository.clearSessionAdminElevatedUntilIfSet).toHaveBeenCalledWith(SID);
  });
});
