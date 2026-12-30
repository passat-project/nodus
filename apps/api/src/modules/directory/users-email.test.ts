import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DIRECTORY_EVENTS, ErrorCode, Permission, type AuthUser } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { RequestSecurityContext } from '../../core/http/request-security-context.js';
import { changeUserEmailOf, type ChangeUserEmailDeps } from './users-email.js';
import type { UserCardRow } from './users.repository.js';

const ACTOR_ID = '11111111-1111-4111-8111-111111111111';
const TARGET_ID = '22222222-2222-4222-8222-222222222222';

const adminActor: AuthUser = {
  id: ACTOR_ID,
  email: 'admin@passatproekt.by',
  displayName: 'Администратор',
  permissions: [Permission.CORE_ADMIN, Permission.DIRECTORY_MANAGE, Permission.USER_MANAGE],
};

/** Собирает минимальную строку карточки пользователя для unit-тестов смены email (#2043). */
function makeCardRow(overrides: Partial<UserCardRow> = {}): UserCardRow {
  const now = new Date('2026-12-30T10:00:00.000Z');
  const nullable = Object.fromEntries(
    'middleName,avatarUrl,avatarFileId,managerId,departmentId,positionId,mobilePhone,city,officeLocation,workRate,gender,birthDate,hiredAt,workdayStart,invitedAt'
      .split(',')
      .map((k) => [k, null]),
  );
  return {
    ...nullable,
    id: TARGET_ID,
    email: 'a.ermakovich@passatproekt.by',
    passwordHash: 'hash',
    lastName: 'Ермакович',
    firstName: 'Анна',
    displayName: 'Ермакович Анна',
    status: 'active',
    isRemote: false,
    customFields: {},
    activatedAt: now,
    createdAt: now,
    updatedAt: now,
    roles: [],
    ...overrides,
  } as UserCardRow;
}

/** Собирает моки зависимостей `changeUserEmailOf`. */
function createDeps(row: UserCardRow | null = makeCardRow()) {
  const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const callOrder: string[] = [];
  const txMock = {} as never;
  const users = {
    lockForUpdate: vi.fn(async () => {
      callOrder.push('lockUser');
    }),
    findCardById: vi.fn(async () => row),
    emailExists: vi.fn(async () => false),
    update: vi.fn(async (_id: string, data: { email: string }) => ({
      ...(row ?? makeCardRow()),
      email: data.email,
    })),
  };
  const guard = {
    lockAdminRole: vi.fn(async () => {
      callOrder.push('lockAdminRole');
      return 'admin-role-id';
    }),
    liveActorPermissions: vi.fn(async (): Promise<readonly Permission[]> => [
      Permission.CORE_ADMIN,
      Permission.DIRECTORY_MANAGE,
    ]),
  };
  const invitations = {
    revokeActive: vi.fn(async () => {
      callOrder.push('revokeTokens');
    }),
  };
  const eventBus = {
    emit: vi.fn(async (_tx: unknown, type: string, payload: Record<string, unknown>) => {
      events.push({ type, payload });
    }),
  };
  const systemMailer = {
    isAvailable: vi.fn(() => true),
    publicUrl: vi.fn(() => 'https://nodus.passatproekt.by'),
    send: vi.fn(async () => ({ status: 'sent' as const })),
  };
  const deps: ChangeUserEmailDeps = {
    users: users as never,
    tx: { run: vi.fn(async (fn) => fn(txMock)) } as never,
    eventBus: eventBus as never,
    guard: guard as never,
    avatarUrlOf: () => null,
    invitations: invitations as never,
    systemMailer,
  };
  return { deps, users, guard, invitations, eventBus, systemMailer, events, callOrder };
}

describe('changeUserEmailOf (#2043)', () => {
  const prevSupervision = process.env.ADMIN_SUPERVISION_EMAILS;

  beforeEach(() => {
    delete process.env.ADMIN_SUPERVISION_EMAILS;
  });

  afterEach(() => {
    if (prevSupervision === undefined) {
      delete process.env.ADMIN_SUPERVISION_EMAILS;
    } else {
      process.env.ADMIN_SUPERVISION_EMAILS = prevSupervision;
    }
  });

  it('меняет email активного сотрудника: нормализует, гасит reset-токены, эмитит события и шлёт уведомление', async () => {
    const { deps, users, invitations, systemMailer, events, callOrder } = createDeps();

    const result = await changeUserEmailOf(
      TARGET_ID.toUpperCase(),
      { email: '  A.Grinyuk@PassatProekt.BY  ' },
      adminActor,
      deps,
    );

    expect(callOrder).toEqual(['lockAdminRole', 'lockUser', 'revokeTokens']);
    expect(users.update).toHaveBeenCalledWith(
      TARGET_ID,
      { email: 'a.grinyuk@passatproekt.by' },
      expect.anything(),
    );
    expect(invitations.revokeActive).toHaveBeenCalledWith(TARGET_ID, 'reset', expect.anything());
    expect(events).toEqual([
      {
        type: DIRECTORY_EVENTS.USER_UPDATED,
        payload: { userId: TARGET_ID, changedFields: ['email'] },
      },
      {
        type: DIRECTORY_EVENTS.USER_EMAIL_CHANGED,
        payload: {
          userId: TARGET_ID,
          oldEmail: 'a.ermakovich@passatproekt.by',
          newEmail: 'a.grinyuk@passatproekt.by',
          status: 'active',
          revokeSessions: true,
        },
      },
    ]);
    expect(systemMailer.send).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'email_changed',
        to: 'a.grinyuk@passatproekt.by',
      }),
    );
    expect(result).toMatchObject({
      id: TARGET_ID,
      oldEmail: 'a.ermakovich@passatproekt.by',
      newEmail: 'a.grinyuk@passatproekt.by',
      revokedSessions: true,
      mailDelivery: { status: 'sent' },
    });
    expect(result.user.email).toBe('a.grinyuk@passatproekt.by');
  });

  it('для приглашённого отзывает invite-токены, не рвёт сессии и не шлёт письмо о смене логина', async () => {
    const { deps, invitations, systemMailer, events } = createDeps(
      makeCardRow({ status: 'invited', activatedAt: null }),
    );

    const result = await changeUserEmailOf(
      TARGET_ID,
      { email: 'fixed@passatproekt.by' },
      adminActor,
      deps,
    );

    expect(invitations.revokeActive).toHaveBeenCalledWith(TARGET_ID, 'invite', expect.anything());
    expect(systemMailer.send).not.toHaveBeenCalled();
    expect(result.revokedSessions).toBe(false);
    expect(result.mailDelivery).toBeUndefined();
    expect(events[1]?.payload).toMatchObject({
      status: 'invited',
      revokeSessions: false,
    });
  });

  it('для уволенного обновляет email, отзывает остатки reset-токенов и не шлёт письмо', async () => {
    const { deps, invitations, systemMailer, events } = createDeps(
      makeCardRow({ status: 'deactivated' }),
    );

    const result = await changeUserEmailOf(
      TARGET_ID,
      { email: 'archive-user@passatproekt.by' },
      adminActor,
      deps,
    );

    expect(invitations.revokeActive).toHaveBeenCalledWith(TARGET_ID, 'reset', expect.anything());
    expect(systemMailer.send).not.toHaveBeenCalled();
    expect(result.revokedSessions).toBe(false);
    expect(result.mailDelivery).toBeUndefined();
    expect(events[1]?.payload).toMatchObject({
      status: 'deactivated',
      revokeSessions: false,
    });
  });

  it('разрешает администратору сменить собственный логин с сохранением текущей сессии (keepSessionId)', async () => {
    const selfRow = makeCardRow({ id: ACTOR_ID, email: 'admin@passatproekt.by' });
    const { deps, events } = createDeps(selfRow);
    const sid = '33333333-3333-4333-8333-333333333333';

    const result = await RequestSecurityContext.run(
      {
        userId: ACTOR_ID,
        sessionId: sid,
        adminMode: true,
        supervision: false,
        adminModeUntil: new Date(Date.now() + 60_000),
      },
      () =>
        changeUserEmailOf(
          ACTOR_ID.toUpperCase(),
          { email: 'admin.new@passatproekt.by' },
          adminActor,
          deps,
        ),
    );

    expect(result.newEmail).toBe('admin.new@passatproekt.by');
    expect(result.keptCurrentSession).toBe(true);
    expect(events[1]?.payload).toMatchObject({
      userId: ACTOR_ID,
      revokeSessions: true,
      keepSessionId: sid,
    });
  });

  it('отказывает 403, если у актора в БД нет активного права CORE_ADMIN', async () => {
    const { deps, guard, users } = createDeps();
    guard.liveActorPermissions.mockResolvedValueOnce([
      Permission.DIRECTORY_MANAGE,
      Permission.USER_MANAGE,
    ]);

    await expect(
      changeUserEmailOf(TARGET_ID, { email: 'a.grinyuk@passatproekt.by' }, adminActor, deps),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

    expect(users.update).not.toHaveBeenCalled();
  });

  it('отказывает 404, если сотрудник не найден', async () => {
    const { deps } = createDeps(null);

    await expect(
      changeUserEmailOf(TARGET_ID, { email: 'a.grinyuk@passatproekt.by' }, adminActor, deps),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });

  it('возвращает DIRECTORY_EMAIL_UNCHANGED при совпадении с текущим адресом (без учёта регистра)', async () => {
    const { deps, users, systemMailer } = createDeps();

    await expect(
      changeUserEmailOf(TARGET_ID, { email: 'A.ERMAKOVICH@PASSATPROEKT.BY' }, adminActor, deps),
    ).rejects.toMatchObject({ code: ErrorCode.DIRECTORY_EMAIL_UNCHANGED });

    expect(users.update).not.toHaveBeenCalled();
    expect(systemMailer.send).not.toHaveBeenCalled();
  });

  it('возвращает DIRECTORY_EMAIL_TAKEN при занятом email и при гонке P2002', async () => {
    const { deps, users } = createDeps();
    users.emailExists.mockResolvedValueOnce(true);

    await expect(
      changeUserEmailOf(TARGET_ID, { email: 'taken@passatproekt.by' }, adminActor, deps),
    ).rejects.toMatchObject({ code: ErrorCode.DIRECTORY_EMAIL_TAKEN });

    users.emailExists.mockResolvedValueOnce(false);
    users.update.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: '7.0.0',
      }),
    );

    await expect(
      changeUserEmailOf(TARGET_ID, { email: 'race@passatproekt.by' }, adminActor, deps),
    ).rejects.toMatchObject({ code: ErrorCode.DIRECTORY_EMAIL_TAKEN });
  });

  it('защищает учётки и адреса ADMIN_SUPERVISION_EMAILS в обе стороны без серверного надзора', async () => {
    process.env.ADMIN_SUPERVISION_EMAILS = 'boss@passatproekt.by';
    // 1. Попытка присвоить адрес супервайзера обычному сотруднику — запрет.
    const d1 = createDeps(makeCardRow({ email: 'user@passatproekt.by' }));
    await expect(
      changeUserEmailOf(TARGET_ID, { email: 'boss@passatproekt.by' }, adminActor, d1.deps),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

    // 2. Попытка сменить адрес самому супервайзеру — запрет.
    const d2 = createDeps(makeCardRow({ email: 'boss@passatproekt.by' }));
    await expect(
      changeUserEmailOf(TARGET_ID, { email: 'new@passatproekt.by' }, adminActor, d2.deps),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

    // 3. При активном серверном надзоре — разрешено.
    const d3 = createDeps(makeCardRow({ email: 'boss@passatproekt.by' }));
    const ok = await RequestSecurityContext.run(
      {
        userId: ACTOR_ID,
        sessionId: 'sess-1',
        adminMode: true,
        supervision: true,
        adminModeUntil: new Date(Date.now() + 60_000),
      },
      () => changeUserEmailOf(TARGET_ID, { email: 'boss2@passatproekt.by' }, adminActor, d3.deps),
    );
    expect(ok.newEmail).toBe('boss2@passatproekt.by');
  });

  it('возвращает not_configured, если системная почта не настроена', async () => {
    const { deps, systemMailer } = createDeps();
    systemMailer.isAvailable.mockReturnValueOnce(false);

    const result = await changeUserEmailOf(
      TARGET_ID,
      { email: 'a.grinyuk@passatproekt.by' },
      adminActor,
      deps,
    );

    expect(result.mailDelivery).toEqual({ status: 'not_configured' });
    expect(systemMailer.send).not.toHaveBeenCalled();
  });
});
