import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, Permission } from '@nodus/contracts';

import { RolesService } from './roles.service.js';

/** Собирает фикстуру роли для тестов удаления и защиты права core.admin (#1639). */
function roleRecord(overrides: Record<string, unknown> = {}) {
  return {
    row: {
      id: 'role-1',
      code: 'editor',
      name: 'Редактор',
      description: null,
      isSystem: false,
      permissions: [{ permission: Permission.DIRECTORY_READ }],
      _count: { users: 0, departments: 0 },
      ...overrides,
    },
    preview: [],
  };
}

describe('RolesService: защита core.admin и deleteRole (#1639)', () => {
  const roles = {
    findAll: vi.fn(),
    findById: vi.fn(),
    lockForUpdate: vi.fn(),
    codeExists: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    addPermission: vi.fn(),
    removePermission: vi.fn(),
  };
  const tx = { run: vi.fn((cb: (t: string) => unknown) => cb('tx-handle')) };
  const eventBus = { emit: vi.fn() };
  const signedUrls = { fileContentUrl: (id: string) => `/api/v1/files/${id}/content` };
  const audience = { roleUserIds: vi.fn() };
  const membership = { effectivePermissions: vi.fn() };

  let service: RolesService;

  beforeEach(() => {
    vi.clearAllMocks();
    roles.lockForUpdate.mockResolvedValue(true);
    audience.roleUserIds.mockResolvedValue([]);
    membership.effectivePermissions.mockResolvedValue([]);
    service = new RolesService(
      roles as never,
      tx as never,
      eventBus as never,
      signedUrls as never,
      audience as never,
      membership as never,
    );
  });

  describe('запрет core.admin для пользовательских ролей (#1639)', () => {
    const adminActor = {
      id: 'admin-1',
      email: 'admin@nodus.by',
      displayName: 'Администратор',
      permissions: [Permission.CORE_ADMIN, Permission.ROLE_MANAGE, Permission.DIRECTORY_READ],
    };

    it('createRole запрещает core.admin даже действующему администратору → 409 ROLE_LOCKED', async () => {
      membership.effectivePermissions.mockResolvedValue(adminActor.permissions);

      await expect(
        service.createRole(
          {
            name: 'Копия админа',
            description: null,
            permissions: [Permission.DIRECTORY_READ, Permission.CORE_ADMIN],
          },
          adminActor,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.ROLE_LOCKED,
        details: { permission: Permission.CORE_ADMIN, reason: 'admin_only' },
      });
      expect(roles.create).not.toHaveBeenCalled();
    });

    it('setPermission запрещает выдавать core.admin пользовательской роли → 409 ROLE_LOCKED', async () => {
      membership.effectivePermissions.mockResolvedValue(adminActor.permissions);
      roles.findById.mockResolvedValue(roleRecord());

      await expect(
        service.setPermission('role-1', Permission.CORE_ADMIN, true, adminActor),
      ).rejects.toMatchObject({
        code: ErrorCode.ROLE_LOCKED,
        details: { permission: Permission.CORE_ADMIN, reason: 'admin_only' },
      });
      expect(roles.addPermission).not.toHaveBeenCalled();
    });

    it('серверные права надзора нельзя выдать даже при CORE_ADMIN → 403 ROLE_PERMISSION_SERVER_MANAGED (#2018)', async () => {
      membership.effectivePermissions.mockResolvedValue(adminActor.permissions);
      await expect(
        service.createRole(
          {
            name: 'Надзор',
            description: null,
            permissions: [Permission.PROJECT_VIEW_SECRET],
          },
          adminActor,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.ROLE_PERMISSION_SERVER_MANAGED });

      roles.findById.mockResolvedValue(roleRecord());
      await expect(
        service.setPermission(
          'role-1',
          Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL,
          true,
          adminActor,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.ROLE_PERMISSION_SERVER_MANAGED });
      expect(roles.create).not.toHaveBeenCalled();
      expect(roles.addPermission).not.toHaveBeenCalled();
    });

    it('снятый администратор со старым JWT без role.manage в БД → 403 FORBIDDEN на всех мутациях', async () => {
      membership.effectivePermissions.mockResolvedValue([Permission.DIRECTORY_READ]);
      roles.findById.mockResolvedValue(roleRecord());

      await expect(
        service.createRole({ name: 'Пустая', description: null, permissions: [] }, adminActor),
      ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
      await expect(
        service.updateRole('role-1', { name: 'Новое имя' }, adminActor),
      ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
      await expect(
        service.setPermission('role-1', Permission.DIRECTORY_READ, false, adminActor),
      ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
      await expect(service.deleteRole('role-1', adminActor.id)).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
      });

      expect(roles.create).not.toHaveBeenCalled();
      expect(roles.update).not.toHaveBeenCalled();
      expect(roles.removePermission).not.toHaveBeenCalled();
      expect(roles.delete).not.toHaveBeenCalled();
    });

    it('актор с role.manage в БД, но без целевого права → 403 ROLE_PERMISSION_NOT_HELD', async () => {
      membership.effectivePermissions.mockResolvedValue([Permission.ROLE_MANAGE]);
      roles.findById.mockResolvedValue(roleRecord());

      await expect(
        service.setPermission('role-1', Permission.WORKFLOW_MANAGE, true, {
          ...adminActor,
          permissions: [Permission.CORE_ADMIN, Permission.ROLE_MANAGE, Permission.WORKFLOW_MANAGE],
        }),
      ).rejects.toMatchObject({ code: ErrorCode.ROLE_PERMISSION_NOT_HELD });
      expect(roles.addPermission).not.toHaveBeenCalled();
    });

    it('серверные права надзора нельзя выдать даже при CORE_ADMIN → 403 ROLE_PERMISSION_SERVER_MANAGED (#2018)', async () => {
      membership.effectivePermissions.mockResolvedValue(adminActor.permissions);
      await expect(
        service.createRole(
          {
            name: 'Надзор',
            description: null,
            permissions: [Permission.PROJECT_VIEW_SECRET],
          },
          adminActor,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.ROLE_PERMISSION_SERVER_MANAGED });

      roles.findById.mockResolvedValue(roleRecord());
      await expect(
        service.setPermission(
          'role-1',
          Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL,
          true,
          adminActor,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.ROLE_PERMISSION_SERVER_MANAGED });
      expect(roles.create).not.toHaveBeenCalled();
      expect(roles.addPermission).not.toHaveBeenCalled();
    });

    it('createRole проверяет codeExists внутри транзакции tx (защита от pool-starvation)', async () => {
      membership.effectivePermissions.mockResolvedValue([Permission.ROLE_MANAGE]);
      roles.codeExists.mockResolvedValue(false);
      roles.create.mockResolvedValue('role-2');
      roles.findById.mockResolvedValue(roleRecord({ id: 'role-2' }));

      await service.createRole({ name: 'Новая', description: null, permissions: [] }, adminActor);

      expect(roles.codeExists).toHaveBeenCalledWith(expect.any(String), 'tx-handle');
    });
  });

  describe('deleteRole', () => {
    beforeEach(() => {
      membership.effectivePermissions.mockResolvedValue([Permission.ROLE_MANAGE]);
    });
    it('системная роль → CONFLICT', async () => {
      roles.findById.mockResolvedValue(roleRecord({ isSystem: true }));

      await expect(service.deleteRole('role-1', 'admin-1')).rejects.toMatchObject({
        code: ErrorCode.CONFLICT,
      });
      expect(roles.delete).not.toHaveBeenCalled();
    });

    it('пользовательская роль с составом удаляется — назначения снимает каскад', async () => {
      roles.findById.mockResolvedValue(roleRecord({ _count: { users: 3, departments: 1 } }));

      await service.deleteRole('role-1', 'admin-1');

      expect(roles.delete).toHaveBeenCalledWith('role-1', 'tx-handle');
    });

    it('свободная несистемная → удаляет + событие в той же транзакции', async () => {
      roles.findById.mockResolvedValue(roleRecord());

      await service.deleteRole('role-1', 'admin-1');

      expect(roles.delete).toHaveBeenCalledWith('role-1', 'tx-handle');
      expect(eventBus.emit).toHaveBeenCalledWith(
        'tx-handle',
        'directory.role.deleted',
        { roleId: 'role-1', code: 'editor', memberCount: 0, departmentCount: 0 },
        expect.objectContaining({ actorId: 'admin-1' }),
      );
    });
  });
});
