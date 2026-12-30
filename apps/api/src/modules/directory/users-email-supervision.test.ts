import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DIRECTORY_EVENTS, ErrorCode, Permission, type AuthUser } from '@nodus/contracts';

import { RequestSecurityContext } from '../../core/http/request-security-context.js';
import { changeUserEmailOf, type ChangeUserEmailDeps } from './users-email.js';
import type { UserCardRow } from './users.repository.js';

const BOSS_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';
const SID = '33333333-3333-4333-8333-333333333333';

const bossActor: AuthUser = {
  id: BOSS_ID,
  email: 'boss@passatproekt.by',
  displayName: 'Руководитель',
  permissions: [Permission.CORE_ADMIN, Permission.DIRECTORY_MANAGE],
};

/** Собирает карточку пользователя для security-тестов надзора при смене email (#2043). */
function makeRow(id: string, email: string): UserCardRow {
  const now = new Date('2026-12-30T10:00:00.000Z');
  const nullable = Object.fromEntries(
    'middleName,avatarUrl,avatarFileId,managerId,departmentId,positionId,mobilePhone,city,officeLocation,workRate,gender,birthDate,hiredAt,workdayStart,invitedAt'
      .split(',')
      .map((k) => [k, null]),
  );
  return {
    ...nullable,
    id,
    email,
    passwordHash: 'hash',
    lastName: 'Тест',
    firstName: 'Сотрудник',
    displayName: 'Тест Сотрудник',
    status: 'active',
    isRemote: false,
    customFields: {},
    activatedAt: now,
    createdAt: now,
    updatedAt: now,
    roles: [],
  } as unknown as UserCardRow;
}

function createDeps(rowsById: Record<string, UserCardRow>) {
  const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const users = {
    lockForUpdate: vi.fn(async () => undefined),
    findCardById: vi.fn(async (id: string) => rowsById[id] ?? null),
    emailExists: vi.fn(async () => false),
    update: vi.fn(async (id: string, data: { email: string }) => ({
      ...rowsById[id]!,
      email: data.email,
    })),
  };
  const guard = {
    lockAdminRole: vi.fn(async () => 'admin-role-id'),
    liveActorPermissions: vi.fn(async () => [Permission.CORE_ADMIN]),
  };
  const deps: ChangeUserEmailDeps = {
    users: users as never,
    tx: { run: vi.fn(async (fn) => fn({} as never)) } as never,
    eventBus: {
      emit: vi.fn(async (_tx: unknown, type: string, payload: Record<string, unknown>) => {
        events.push({ type, payload });
      }),
    } as never,
    guard: guard as never,
    avatarUrlOf: () => null,
    invitations: { revokeActive: vi.fn(async () => undefined) } as never,
    systemMailer: {
      isAvailable: () => false,
      publicUrl: () => null,
      send: vi.fn(),
    },
  };
  return { deps, events };
}

describe('changeUserEmailOf — защита серверного надзора (#2043)', () => {
  const prevSupervision = process.env.ADMIN_SUPERVISION_EMAILS;

  beforeEach(() => {
    process.env.ADMIN_SUPERVISION_EMAILS = 'boss@passatproekt.by';
  });

  afterEach(() => {
    if (prevSupervision === undefined) {
      delete process.env.ADMIN_SUPERVISION_EMAILS;
    } else {
      process.env.ADMIN_SUPERVISION_EMAILS = prevSupervision;
    }
  });

  it('при выводе собственной учётки из ADMIN_SUPERVISION_EMAILS не сохраняет keepSessionId (отзывает все сессии)', async () => {
    const { deps, events } = createDeps({
      [BOSS_ID]: makeRow(BOSS_ID, 'boss@passatproekt.by'),
    });

    const result = await RequestSecurityContext.run(
      {
        userId: BOSS_ID,
        sessionId: SID,
        adminMode: true,
        supervision: true,
        adminModeUntil: new Date(Date.now() + 60_000),
      },
      () => changeUserEmailOf(BOSS_ID, { email: 'regular@passatproekt.by' }, bossActor, deps),
    );

    expect(result.keptCurrentSession).toBeUndefined();
    const emailEvent = events.find((e) => e.type === DIRECTORY_EVENTS.USER_EMAIL_CHANGED);
    expect(emailEvent?.payload).toMatchObject({
      userId: BOSS_ID,
      revokeSessions: true,
    });
    expect(emailEvent?.payload).not.toHaveProperty('keepSessionId');
  });

  it('отказывает 403 при попытке присвоить адрес из ADMIN_SUPERVISION_EMAILS по устаревшему JWT (живой email актора в БД уже не супервайзер)', async () => {
    const { deps } = createDeps({
      [BOSS_ID]: makeRow(BOSS_ID, 'regular@passatproekt.by'),
      [OTHER_ID]: makeRow(OTHER_ID, 'other@passatproekt.by'),
    });

    await expect(
      RequestSecurityContext.run(
        {
          userId: BOSS_ID,
          sessionId: SID,
          adminMode: true,
          supervision: true,
          adminModeUntil: new Date(Date.now() + 60_000),
        },
        () => changeUserEmailOf(OTHER_ID, { email: 'boss@passatproekt.by' }, bossActor, deps),
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
  });
});
