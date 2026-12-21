import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, Permission, type AuthUser } from '@nodus/contracts';

import { InvitationsService } from './invitations.service.js';

const ACTOR: AuthUser = {
  id: '00000000-0000-4000-8000-000000000099',
  email: 'hr@nodus.by',
  displayName: 'HR',
  permissions: ['directory.manage', 'user.manage'],
};

/** Собирает InvitationsService с моком RoleAssignmentGuard для проверки эскалации прав (SEC-01). */
function setup() {
  const invitations = {
    lockUser: vi.fn(),
    findUserById: vi.fn(),
    revokeActive: vi.fn(),
    createToken: vi.fn(),
  };
  const references = {
    lockDepartmentTree: vi.fn(),
  };
  const guard = {
    assertEffectiveRolesHeld: vi.fn(),
    lockAdminRole: vi.fn(),
    liveActorPermissions: vi
      .fn()
      .mockResolvedValue([Permission.DIRECTORY_MANAGE, Permission.USER_MANAGE]),
  };
  const service = new InvitationsService(
    invitations as never,
    {} as never,
    { hash: vi.fn(), generateSecureToken: vi.fn(() => 'tok') } as never,
    { run: vi.fn(async (fn: (tx: unknown) => unknown) => fn({})) } as never,
    { emit: vi.fn() } as never,
    references as never,
    {} as never,
    guard as never,
    {} as never,
    { isAvailable: () => false, publicUrl: () => null, send: vi.fn() } as never,
  );
  return { service, invitations, guard, references };
}

describe('InvitationsService: защита RoleAssignmentGuard (SEC-01)', () => {
  it('reissueInvitation блокируется, если роли целевого пользователя шире прав актора', async () => {
    const { service, invitations, guard } = setup();
    invitations.lockUser.mockResolvedValue({
      id: 'user-1',
      status: 'invited',
      activatedAt: null,
    });
    invitations.findUserById.mockResolvedValue({ id: 'user-1', email: 'a@b.by' });
    guard.assertEffectiveRolesHeld.mockRejectedValueOnce({ code: ErrorCode.FORBIDDEN });

    await expect(service.reissueInvitation('user-1', ACTOR)).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });
    expect(guard.assertEffectiveRolesHeld).toHaveBeenCalledWith(
      ACTOR,
      'user-1',
      [],
      {},
      {
        includeInactive: true,
      },
    );
    expect(invitations.revokeActive).not.toHaveBeenCalled();
    expect(invitations.createToken).not.toHaveBeenCalled();
  });

  it('issuePasswordReset блокируется при попытке сбросить пароль Администратора', async () => {
    const { service, invitations, guard } = setup();
    invitations.lockUser.mockResolvedValue({ id: 'admin-target', status: 'active' });
    invitations.findUserById.mockResolvedValue({ id: 'admin-target' });
    guard.assertEffectiveRolesHeld.mockRejectedValueOnce({ code: ErrorCode.FORBIDDEN });

    await expect(service.issuePasswordReset('admin-target', ACTOR)).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });
    expect(invitations.revokeActive).not.toHaveBeenCalled();
    expect(invitations.createToken).not.toHaveBeenCalled();
  });

  it('W9-06: устаревший JWT без живых прав в БД отклоняется на перевыпуске и сбросе пароля', async () => {
    const { service, invitations, guard, references } = setup();
    invitations.lockUser.mockResolvedValue({
      id: 'user-1',
      status: 'invited',
      activatedAt: null,
    });
    invitations.findUserById.mockResolvedValue({ id: 'user-1', email: 'a@b.by' });
    guard.liveActorPermissions.mockResolvedValueOnce([]);

    await expect(service.reissueInvitation('user-1', ACTOR)).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });
    expect(references.lockDepartmentTree).toHaveBeenCalled();
    expect(guard.lockAdminRole).toHaveBeenCalled();
    expect(invitations.createToken).not.toHaveBeenCalled();

    invitations.lockUser.mockResolvedValue({ id: 'user-2', status: 'active' });
    invitations.findUserById.mockResolvedValue({ id: 'user-2', email: 'b@b.by' });
    guard.liveActorPermissions.mockResolvedValueOnce([Permission.DIRECTORY_MANAGE]);

    await expect(service.issuePasswordReset('user-2', ACTOR)).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });
    expect(invitations.createToken).not.toHaveBeenCalled();
  });

  it('W9-06: createInvitation отклоняется с 403, если у актора отозван живой directory.manage в БД', async () => {
    const invitations = {
      lockUser: vi.fn(),
      findUserById: vi.fn(),
      revokeActive: vi.fn(),
      createToken: vi.fn(),
    };
    const users = { emailExists: vi.fn().mockResolvedValue(false), create: vi.fn() };
    const references = {
      lockDepartmentTree: vi.fn(),
      ensureDepartment: vi.fn(),
      lockPositions: vi.fn(),
      ensurePosition: vi.fn(),
    };
    const guard = {
      assertEffectiveRolesHeld: vi.fn(),
      lockAdminRole: vi.fn(),
      liveActorPermissions: vi.fn().mockResolvedValue([]),
    };
    const service = new InvitationsService(
      invitations as never,
      users as never,
      { hash: vi.fn(), generateSecureToken: vi.fn(() => 'tok') } as never,
      { run: vi.fn(async (fn: (tx: unknown) => unknown) => fn({})) } as never,
      { emit: vi.fn() } as never,
      references as never,
      { recomputeUsers: vi.fn() } as never,
      guard as never,
      { lockRegistry: vi.fn(), prepareUpdate: vi.fn(), definitions: vi.fn() } as never,
      { isAvailable: () => false, publicUrl: () => null, send: vi.fn() } as never,
    );

    await expect(
      service.createInvitation(
        {
          email: 'new@nodus.by',
          lastName: 'Тестов',
          firstName: 'Иван',
          middleName: null,
          positionId: 'pos-1',
          departmentId: 'dep-1',
          workRate: 1,
          hiredAt: null,
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    expect(guard.lockAdminRole).toHaveBeenCalled();
    expect(users.create).not.toHaveBeenCalled();
    expect(invitations.createToken).not.toHaveBeenCalled();
  });
});
