import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, Permission, SystemRole } from '@nodus/contracts';

import { RoleAssignmentGuard } from './role-assignment-guard.service.js';
import { activateUserOf, deactivateUserOf, type LifecycleDeps } from './users-lifecycle.js';
import { updateUserOf, type UpdateUserDeps } from './users-update.js';
import { actor, withRoles } from './users-service.test-fixtures.js';

/**
 * Защита выдачи/снятия роли «Администратор» в профиле сотрудника (#1639):
 * - запрет самоизменения ролей (даже действующему администратору);
 * - требование `role.manage` для любых `roleIds`;
 * - требование живого `core.admin` из БД для выдачи и снятия `SystemRole.ADMIN`;
 * - отказ при устаревшем JWT, когда в БД админские права уже отозваны.
 */

describe('updateUserOf: защита роли «Администратор» и живые права из БД (#1639)', () => {
  const users = {
    findCardById: vi.fn(),
    update: vi.fn(),
    setRoles: vi.fn(),
    lockForUpdate: vi.fn(),
  };
  const roles = {
    countByIds: vi.fn(),
    lockByCodeForUpdate: vi.fn(),
    lockForUpdate: vi.fn(),
    permissionsByIds: vi.fn(),
    countActiveDirectMembers: vi.fn(),
  };
  const membership = {
    effectiveRoleIds: vi.fn(),
    effectivePermissions: vi.fn(),
  };
  const tx = { run: vi.fn((cb: (t: string) => unknown) => cb('tx-handle')) };
  const eventBus = { emit: vi.fn() };
  const references = {
    ensureDepartment: vi.fn(),
    lockPositions: vi.fn(),
    ensurePosition: vi.fn(),
  };
  const departments = { lockTree: vi.fn(), lockForUpdate: vi.fn() };
  const managers = { recomputeUsers: vi.fn() };
  const fields = { lockRegistry: vi.fn(), prepareUpdate: vi.fn() };

  let deps: UpdateUserDeps;

  beforeEach(() => {
    vi.clearAllMocks();
    roles.countByIds.mockImplementation(async (ids: string[]) => ids.length);
    roles.lockByCodeForUpdate.mockResolvedValue('role-admin');
    roles.countActiveDirectMembers.mockResolvedValue(2);
    roles.permissionsByIds.mockResolvedValue(new Map([['role-admin', [Permission.CORE_ADMIN]]]));
    membership.effectiveRoleIds.mockResolvedValue([]);
    membership.effectivePermissions.mockResolvedValue([
      Permission.CORE_ADMIN,
      Permission.ROLE_MANAGE,
    ]);
    const guard = new RoleAssignmentGuard(roles as never, membership as never);
    deps = {
      users: users as never,
      roles: roles as never,
      tx: tx as never,
      eventBus: eventBus as never,
      guard,
      references: references as never,
      departments: departments as never,
      managers: managers as never,
      fields: fields as never,
      avatarUrlOf: () => null,
    };
  });

  it('запрещает менять роли самому себе даже с полными правами администратора', async () => {
    users.findCardById.mockResolvedValue(
      withRoles([{ id: 'role-emp', code: 'employee', name: 'Сотрудник' }]),
    );
    const selfActor = actor([Permission.CORE_ADMIN, Permission.ROLE_MANAGE]);

    await expect(
      updateUserOf(selfActor.id, { roleIds: ['role-emp', 'role-admin'] }, selfActor, deps),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    expect(users.setRoles).not.toHaveBeenCalled();
  });

  it('запрещает менять roleIds без права role.manage (только directory.manage)', async () => {
    users.findCardById.mockResolvedValue(
      withRoles([{ id: 'role-emp', code: 'employee', name: 'Сотрудник' }]),
    );
    membership.effectivePermissions.mockResolvedValue([Permission.DIRECTORY_MANAGE]);

    await expect(
      updateUserOf('user-1', { roleIds: ['role-emp'] }, actor([Permission.DIRECTORY_MANAGE]), deps),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    expect(users.setRoles).not.toHaveBeenCalled();
  });

  it('запрещает снимать роль «Администратор» сотруднику с role.manage без core.admin', async () => {
    users.findCardById.mockResolvedValue(
      withRoles([
        { id: 'role-emp', code: 'employee', name: 'Сотрудник' },
        { id: 'role-admin', code: SystemRole.ADMIN, name: 'Администратор' },
      ]),
    );
    membership.effectivePermissions.mockResolvedValue([
      Permission.DIRECTORY_MANAGE,
      Permission.ROLE_MANAGE,
    ]);

    await expect(
      updateUserOf(
        'user-1',
        { roleIds: ['role-emp'] },
        actor([Permission.DIRECTORY_MANAGE, Permission.ROLE_MANAGE]),
        deps,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    expect(users.setRoles).not.toHaveBeenCalled();
  });

  it('отклоняет выдачу роли «Администратор» по устаревшему JWT, если в БД админка уже снята', async () => {
    users.findCardById.mockResolvedValue(
      withRoles([{ id: 'role-emp', code: 'employee', name: 'Сотрудник' }]),
    );
    // В JWT актора ещё старые права админа, но БД уже возвращает только базовые права.
    membership.effectivePermissions.mockResolvedValue([Permission.DIRECTORY_READ]);

    await expect(
      updateUserOf(
        'user-1',
        { roleIds: ['role-emp', 'role-admin'] },
        actor([Permission.CORE_ADMIN, Permission.ROLE_MANAGE, Permission.DIRECTORY_MANAGE]),
        deps,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    expect(users.setRoles).not.toHaveBeenCalled();
  });

  it('запрещает выдавать роли деактивированному сотруднику → 409 CONFLICT (защита от обхода bind)', async () => {
    users.findCardById.mockResolvedValue({
      ...withRoles([]),
      status: 'deactivated',
    });

    await expect(
      updateUserOf(
        'user-1',
        { roleIds: ['role-admin'] },
        actor([Permission.CORE_ADMIN, Permission.ROLE_MANAGE]),
        deps,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.CONFLICT });
    expect(users.setRoles).not.toHaveBeenCalled();
  });

  it('UUID роли admin в верхнем регистре не обходит проверку core.admin → 403', async () => {
    users.findCardById.mockResolvedValue(
      withRoles([{ id: 'role-emp', code: 'employee', name: 'Сотрудник' }]),
    );
    membership.effectivePermissions.mockResolvedValue([
      Permission.DIRECTORY_MANAGE,
      Permission.ROLE_MANAGE,
    ]);

    await expect(
      updateUserOf(
        'USER-1',
        { roleIds: ['ROLE-EMP', 'ROLE-ADMIN'] },
        actor([Permission.DIRECTORY_MANAGE, Permission.ROLE_MANAGE]),
        deps,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    expect(users.setRoles).not.toHaveBeenCalled();
  });

  it('берёт замок строки admin строго ДО чтения живых прав актора (защита от TOCTOU)', async () => {
    users.findCardById.mockResolvedValue(
      withRoles([{ id: 'role-emp', code: 'employee', name: 'Сотрудник' }]),
    );
    membership.effectiveRoleIds
      .mockResolvedValueOnce(['role-emp'])
      .mockResolvedValueOnce(['role-emp']);

    await updateUserOf(
      'user-1',
      { roleIds: ['role-emp'] },
      actor([Permission.CORE_ADMIN, Permission.ROLE_MANAGE]),
      deps,
    );

    const lockOrder = roles.lockByCodeForUpdate.mock.invocationCallOrder[0]!;
    const permsOrder = membership.effectivePermissions.mock.invocationCallOrder[0]!;
    expect(lockOrder).toBeLessThan(permsOrder);
  });

  it('activateUserOf и deactivateUserOf запрещают не-админу трогать администратора → 403', async () => {
    const lifecycleDeps: LifecycleDeps = {
      users: users as never,
      roles: roles as never,
      tx: tx as never,
      eventBus: eventBus as never,
      departments: { ...departments, clearHeadAndDeputy: vi.fn().mockResolvedValue([]) } as never,
      managers: { ...managers, recomputeDepartments: vi.fn().mockResolvedValue([]) } as never,
      guard: deps.guard,
      avatarUrlOf: () => null,
    };
    membership.effectivePermissions.mockResolvedValue([Permission.DIRECTORY_MANAGE]);

    // Попытка вернуть в работу уволенного админа без core.admin → 403
    users.findCardById.mockResolvedValue({
      ...withRoles([{ id: 'role-admin', code: SystemRole.ADMIN, name: 'Администратор' }]),
      status: 'deactivated',
    });
    await expect(
      activateUserOf('user-1', actor([Permission.DIRECTORY_MANAGE]), lifecycleDeps),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    expect(users.update).not.toHaveBeenCalled();

    // Попытка уволить действующего админа без core.admin → 403
    users.findCardById.mockResolvedValue(
      withRoles([{ id: 'role-admin', code: SystemRole.ADMIN, name: 'Администратор' }]),
    );
    await expect(
      deactivateUserOf('user-1', actor([Permission.DIRECTORY_MANAGE]), lifecycleDeps),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    expect(users.update).not.toHaveBeenCalled();
  });

  it('TOCTOU статуса в updateUserOf: увольнение между before и tx → 409 CONFLICT без setRoles (в т.ч. при lockedId=null)', async () => {
    roles.lockByCodeForUpdate.mockResolvedValueOnce(null);
    users.findCardById
      .mockResolvedValueOnce(withRoles([])) // before: active
      .mockResolvedValueOnce({ ...withRoles([]), status: 'deactivated' }); // внутри tx под замком

    await expect(
      updateUserOf(
        'user-1',
        { roleIds: ['role-secret'] },
        actor([Permission.CORE_ADMIN, Permission.ROLE_MANAGE]),
        deps,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.CONFLICT });
    expect(users.setRoles).not.toHaveBeenCalled();
  });

  it('перевод invited-сотрудника в отдел с чужой ролью проверяет bind с includeInactive: true → 403', async () => {
    users.findCardById.mockResolvedValue({ ...withRoles([]), status: 'invited' });
    membership.effectivePermissions.mockResolvedValue([Permission.DIRECTORY_MANAGE]);
    membership.effectiveRoleIds.mockResolvedValueOnce([]).mockResolvedValueOnce(['role-secret']);
    roles.permissionsByIds.mockResolvedValue(
      new Map([['role-secret', [Permission.WORKFLOW_MANAGE]]]),
    );

    await expect(
      updateUserOf('user-1', { departmentId: 'dep-secret' }, actor([Permission.DIRECTORY_MANAGE]), {
        ...deps,
        users: {
          ...users,
          findDepartmentId: vi.fn().mockResolvedValue('dep-basic'),
        } as never,
        departments: {
          ...departments,
          clearLeadershipIn: vi.fn().mockResolvedValue(false),
        } as never,
        managers: {
          ...managers,
          recomputeDepartments: vi.fn().mockResolvedValue([]),
        } as never,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.ROLE_PERMISSION_NOT_HELD });
    expect(membership.effectiveRoleIds).toHaveBeenCalledWith('user-1', 'tx-handle', {
      includeInactive: true,
      bypassSecurityContext: true,
    });
  });

  it('порядок замков при переводе + customFields: adminRole берётся строго ДО lockRegistry (защита от 40P01)', async () => {
    users.findCardById.mockResolvedValue(withRoles([]));
    fields.prepareUpdate.mockResolvedValue({ next: {}, changes: [] });

    await updateUserOf(
      'user-1',
      { departmentId: 'dep-1', customFields: { f1: 'v1' } },
      actor([Permission.DIRECTORY_MANAGE]),
      {
        ...deps,
        users: {
          ...users,
          findDepartmentId: vi.fn().mockResolvedValue('dep-1'),
        } as never,
      },
    );

    const adminLockOrder = roles.lockByCodeForUpdate.mock.invocationCallOrder[0]!;
    const registryLockOrder = fields.lockRegistry.mock.invocationCallOrder[0]!;
    expect(adminLockOrder).toBeLessThan(registryLockOrder);
  });

  it('идемпотентность deactivateUserOf и activateUserOf под замком: параллельный вызов не дублирует событие', async () => {
    const lifecycleDeps: LifecycleDeps = {
      users: users as never,
      roles: roles as never,
      tx: tx as never,
      eventBus: eventBus as never,
      departments: { ...departments, clearHeadAndDeputy: vi.fn().mockResolvedValue([]) } as never,
      managers: { ...managers, recomputeDepartments: vi.fn().mockResolvedValue([]) } as never,
      guard: deps.guard,
      avatarUrlOf: () => null,
    };

    // Между before (active) и tx другой запрос уже деактивировал сотрудника.
    users.findCardById
      .mockResolvedValueOnce(withRoles([]))
      .mockResolvedValueOnce({ ...withRoles([]), status: 'deactivated' });
    await deactivateUserOf('user-1', actor([Permission.CORE_ADMIN]), lifecycleDeps);
    expect(users.update).not.toHaveBeenCalled();
    expect(eventBus.emit).not.toHaveBeenCalled();

    // Между before (deactivated) и tx другой запрос уже активировал сотрудника.
    users.findCardById
      .mockResolvedValueOnce({ ...withRoles([]), status: 'deactivated' })
      .mockResolvedValueOnce(withRoles([]));
    await activateUserOf('user-1', actor([Permission.CORE_ADMIN]), lifecycleDeps);
    expect(users.update).not.toHaveBeenCalled();
    expect(eventBus.emit).not.toHaveBeenCalled();
  });
});
