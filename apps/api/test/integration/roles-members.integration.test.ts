import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Redis } from 'ioredis';
import { DIRECTORY_EVENTS, ErrorCode, Permission, roleSchema } from '@nodus/contracts';

import { EventDispatcher } from '../../src/core/events/event-dispatcher.js';
import { REDIS_CLIENT } from '../../src/core/redis/redis.module.js';
import { IdentityLoader } from '../../src/modules/auth/identity.loader.js';
import { TokenService } from '../../src/modules/auth/token.service.js';
import { dispatchOwnEvent } from './outbox-test-utils.js';
import { setupRolesFixture } from './roles-fixtures.js';

/**
 * Состав роли на живом стеке (#379, ADR-0034): bind, последний администратор,
 * подразделения и наследование вниз по оргструктуре, события и аудит.
 * Сценарии 12–15, 17, 19–21 — §00.9-B плана.
 */
describe('Роли: состав (#379)', () => {
  let f: Awaited<ReturnType<typeof setupRolesFixture>>;
  let parent: string;
  let child: string;
  let neighbor: string;
  let legal: string;

  beforeAll(async () => {
    f = await setupRolesFixture();
    const department = (name: string, data: { parentId?: string; kind?: 'management' | 'legal' }) =>
      f.prisma.department
        .create({
          data: {
            name: `${name} ${f.runId}`,
            kind: data.kind ?? 'management',
            parentId: data.parentId,
          },
          select: { id: true },
        })
        .then((row) => row.id);
    parent = await department('IT-родитель', {});
    child = await department('IT-дочернее', { parentId: parent });
    neighbor = await department('IT-соседнее', {});
    legal = await department('IT-юридическое', { kind: 'legal' });
    await f.prisma.user.update({
      where: { id: f.users.limited.id },
      data: { departmentId: child },
    });
    await f.prisma.user.update({
      where: { id: f.users.employee.id },
      data: { departmentId: neighbor },
    });
  });

  afterAll(async () => {
    await f.prisma.department.deleteMany({
      where: { id: { in: [child, parent, neighbor, legal] } },
    });
    await f.cleanup();
  });

  const membersUrl = (roleId: string, kind: 'users' | 'departments', id: string) =>
    `/directory/roles/${roleId}/members/${kind}/${id}`;
  /**
   * Прокачивает отложенное событие отзыва прав (`directory.role.access_changed`)
   * именно для `roleId` через `dispatchOwnEvent` и снимает 5-секундный стоп-лист
   * `revoked-before` в Redis (#866, #1278, #1392): одиночный `dispatchPending()`
   * берёт ≤ 50 событий из общего outbox шарда и мог пропустить своё событие.
   */
  const clearRevocation = async (roleId: string, ...userIds: string[]) => {
    const pending = await f.prisma.event.findFirst({
      where: {
        type: DIRECTORY_EVENTS.ROLE_ACCESS_CHANGED,
        aggregateId: roleId,
        publishedAt: null,
      },
      select: { id: true },
      orderBy: { seq: 'desc' },
    });
    if (pending) {
      await dispatchOwnEvent(f.app.get(EventDispatcher), f.prisma, pending.id);
    }
    const redis = f.app.get<Redis>(REDIS_CLIENT);
    await Promise.all(
      userIds.map((id) => redis.del(`nodus:auth:revoked-before:${id.toLowerCase()}`)),
    );
  };
  const permissionsOf = async (user: typeof f.users.manager) => {
    const response = await f.api(user, 'GET', '/auth/me');
    expect(response.status).toBe(200);
    return ((await response.json()) as { permissions: string[] }).permissions;
  };
  /** Токен действующего администратора с активным режимом администратора и сессией в БД (#2018). */
  const mintActiveAdmin = async (user: typeof f.users.manager) => {
    const adminModeUntil = new Date(Date.now() + 60 * 60 * 1000);
    const session = await f.prisma.session.create({
      data: {
        userId: user.id,
        refreshTokenHash: randomUUID(),
        userAgent: 'integration-test',
        ip: '127.0.0.1',
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        adminElevatedUntil: adminModeUntil,
      },
      select: { id: true },
    });
    const identity = await f.app.get(IdentityLoader).load(user.id, undefined, { adminMode: true });
    expect(identity).not.toBeNull();
    const token = await f.app.get(TokenService).signAccessToken(
      {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        permissions: identity!.permissions,
      },
      session.id,
      { adminModeUntil },
    );
    return { ...user, token };
  };

  it('12. участник получает права роли, после удаления — теряет', async () => {
    const roleId = await f.createRole('Проба 12', [Permission.CUSTOM_FIELD_MANAGE]);

    const added = await f.api(
      f.users.manager,
      'PUT',
      membersUrl(roleId, 'users', f.users.limited.id),
      { key: randomUUID() },
    );
    expect(added.status).toBe(200);
    expect(roleSchema.parse(await added.json()).memberCount).toBe(1);
    await clearRevocation(roleId, f.users.limited.id);
    expect(await permissionsOf(f.users.limited)).toContain(Permission.CUSTOM_FIELD_MANAGE);

    await f.api(f.users.manager, 'DELETE', membersUrl(roleId, 'users', f.users.limited.id), {
      key: randomUUID(),
    });
    await clearRevocation(roleId, f.users.limited.id);
    expect(await permissionsOf(f.users.limited)).not.toContain(Permission.CUSTOM_FIELD_MANAGE);
  });

  it('13. bind: роль с чужим правом не назначить → 403', async () => {
    const roleId = await f.createRole('Проба 13', [Permission.WORKFLOW_MANAGE]);

    const denied = await f.api(
      f.users.limited,
      'PUT',
      membersUrl(roleId, 'users', f.users.employee.id),
      { key: randomUUID() },
    );

    expect(denied.status).toBe(403);
    const body = (await denied.json()) as { code: string; details: { permissions: string[] } };
    expect(body.code).toBe(ErrorCode.ROLE_PERMISSION_NOT_HELD);
    expect(body.details.permissions).toEqual([Permission.WORKFLOW_MANAGE]);
  });

  it('14. последнего администратора убрать нельзя → 409, состав восстановлен', async () => {
    const saved = await f.prisma.userRole.findMany({
      where: { roleId: f.adminRoleId },
      select: { userId: true },
    });
    try {
      // Гарантируем `core.admin` и `role.manage` на системной роли «Администратор» (#1639):
      // управлять её составом может только действующий администратор.
      await f.prisma.rolePermission.createMany({
        data: [
          { roleId: f.adminRoleId, permission: Permission.CORE_ADMIN },
          { roleId: f.adminRoleId, permission: Permission.ROLE_MANAGE },
        ],
        skipDuplicates: true,
      });
      await f.prisma.userRole.deleteMany({ where: { roleId: f.adminRoleId } });
      await f.prisma.userRole.createMany({
        data: [
          { roleId: f.adminRoleId, userId: f.users.manager.id },
          { roleId: f.adminRoleId, userId: f.users.employee.id },
        ],
      });
      const activeAdmin = await mintActiveAdmin(f.users.manager);

      const first = await f.api(
        activeAdmin,
        'DELETE',
        membersUrl(f.adminRoleId, 'users', f.users.employee.id),
        { key: randomUUID() },
      );
      expect(first.status).toBe(200);

      // Последний действующий админ (`manager`) не может снять роль даже с самого себя → 409.
      const last = await f.api(
        activeAdmin,
        'DELETE',
        membersUrl(f.adminRoleId, 'users', f.users.manager.id),
        { key: randomUUID() },
      );
      expect(last.status).toBe(409);
      expect(((await last.json()) as { code: string }).code).toBe(ErrorCode.ROLE_LAST_ADMIN);
    } finally {
      await f.prisma.userRole.deleteMany({ where: { roleId: f.adminRoleId } });
      await f.prisma.userRole.createMany({
        data: saved.map((row) => ({ roleId: f.adminRoleId, userId: row.userId })),
        skipDuplicates: true,
      });
      await clearRevocation(f.adminRoleId, f.users.manager.id, f.users.employee.id);
    }
  });

  it('15. подразделение: права доходят до вложенного, не доходят до соседнего и архивного', async () => {
    const roleId = await f.createRole('Проба 15', [Permission.CUSTOM_FIELD_MANAGE]);

    const bound = await f.api(f.users.manager, 'PUT', membersUrl(roleId, 'departments', parent), {
      key: randomUUID(),
    });
    expect(bound.status).toBe(200);
    expect(roleSchema.parse(await bound.json()).departmentCount).toBe(1);
    // Привязка подразделения шлёт directory.role.access_changed — его отзыв токенов
    // не должен сработать посреди проверок ниже (флак #1392: 401 вместо 200).
    await clearRevocation(roleId, f.users.limited.id, f.users.employee.id);

    expect(await permissionsOf(f.users.limited)).toContain(Permission.CUSTOM_FIELD_MANAGE);
    expect(await permissionsOf(f.users.employee)).not.toContain(Permission.CUSTOM_FIELD_MANAGE);

    // Архивная привязка прав не даёт: подразделение выключили — роль не действует.
    await f.prisma.department.update({ where: { id: parent }, data: { isActive: false } });
    expect(await permissionsOf(f.users.limited)).not.toContain(Permission.CUSTOM_FIELD_MANAGE);
  });

  it('17. удаление роли с привязанным подразделением → 204, привязка снимается', async () => {
    const roleId = await f.createRole('Проба 17', []);
    await f.api(f.users.manager, 'PUT', membersUrl(roleId, 'departments', neighbor), {
      key: randomUUID(),
    });

    const response = await f.api(f.users.manager, 'DELETE', `/directory/roles/${roleId}`, {
      key: randomUUID(),
    });

    expect(response.status).toBe(204);
    expect((await f.api(f.users.manager, 'GET', `/directory/roles/${roleId}`)).status).toBe(404);
    expect(await f.prisma.departmentRole.count({ where: { roleId } })).toBe(0);
  });

  it('19. подразделение в роли «Администратор» → 403 не-админу и 409 ROLE_LOCKED действующему админу', async () => {
    // Не-админ с `role.manage` не может менять состав «Администратора» (#1639).
    const denied = await f.api(
      f.users.manager,
      'PUT',
      membersUrl(f.adminRoleId, 'departments', neighbor),
      { key: randomUUID() },
    );
    expect(denied.status).toBe(403);

    // Действующий администратор получает 409 ROLE_LOCKED (reason departments).
    await f.prisma.rolePermission.createMany({
      data: [
        { roleId: f.adminRoleId, permission: Permission.CORE_ADMIN },
        { roleId: f.adminRoleId, permission: Permission.ROLE_MANAGE },
      ],
      skipDuplicates: true,
    });
    await f.prisma.userRole.createMany({
      data: [{ roleId: f.adminRoleId, userId: f.users.manager.id }],
      skipDuplicates: true,
    });
    try {
      const activeAdmin = await mintActiveAdmin(f.users.manager);
      const response = await f.api(
        activeAdmin,
        'PUT',
        membersUrl(f.adminRoleId, 'departments', neighbor),
        { key: randomUUID() },
      );

      expect(response.status).toBe(409);
      const body = (await response.json()) as { code: string; details: { reason: string } };
      expect(body.code).toBe(ErrorCode.ROLE_LOCKED);
      expect(body.details.reason).toBe('departments');
    } finally {
      await f.prisma.userRole.deleteMany({
        where: { roleId: f.adminRoleId, userId: f.users.manager.id },
      });
    }
  });

  it('20. юридическое подразделение и несуществующий сотрудник → 400', async () => {
    const roleId = await f.createRole('Проба 20', []);

    const legalResponse = await f.api(
      f.users.manager,
      'PUT',
      membersUrl(roleId, 'departments', legal),
      { key: randomUUID() },
    );
    expect(legalResponse.status).toBe(400);

    const missing = await f.api(f.users.manager, 'PUT', membersUrl(roleId, 'users', randomUUID()), {
      key: randomUUID(),
    });
    expect(missing.status).toBe(400);
  });

  it('21. members_changed один раз, повтор без события, аудит на каждый вызов', async () => {
    const roleId = await f.createRole('Проба 21', []);
    const url = membersUrl(roleId, 'users', f.users.employee.id);

    await f.api(f.users.manager, 'PUT', url, { key: randomUUID() });
    await f.api(f.users.manager, 'PUT', url, { key: randomUUID() });

    const events = await f.eventsFor(roleId, 'directory.role.members_changed');
    expect(events).toHaveLength(1);
    expect(events[0]!.payload).toMatchObject({
      roleId,
      kind: 'user',
      targetId: f.users.employee.id,
      added: true,
    });
    // Аудит пишет интерсептор после ответа (не в транзакции) — ждём строки.
    await expect
      .poll(async () => (await f.auditFor(roleId, 'directory.role.member_add')).length)
      .toBe(2);

    await f.api(f.users.manager, 'DELETE', url, { key: randomUUID() });
    await expect
      .poll(async () => (await f.auditFor(roleId, 'directory.role.member_remove')).length)
      .toBe(1);
  });
});
