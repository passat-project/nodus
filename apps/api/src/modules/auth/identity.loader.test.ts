import { describe, expect, it, vi } from 'vitest';
import { Permission, SystemRole } from '@nodus/contracts';

import { IdentityLoader } from './identity.loader.js';

const PROFILE = {
  id: 'u1',
  email: 'u1@nodus.by',
  displayName: 'Сотрудник',
  status: 'active' as const,
};

/** Права — из порта ролей, профиль — из auth-репозитория (#379, ADR-0034 п. 4, #2018). */
describe('IdentityLoader', () => {
  it('профиль + права порта (вне режима админа excludeAdmin: true, canElevateAdmin по роли admin)', async () => {
    const repo = { findProfileById: vi.fn(async () => PROFILE) };
    const membership = {
      effectivePermissions: vi.fn(async () => [Permission.TASK_CREATE]),
      effectiveRoles: vi.fn(async () => [{ id: 'r-emp', code: 'employee' }]),
      effectiveRoleIds: vi.fn(),
    };

    const identity = await new IdentityLoader(repo as never, membership as never).load('u1');

    expect(identity).toEqual({
      ...PROFILE,
      permissions: [Permission.TASK_CREATE],
      canElevateAdmin: false,
    });
    expect(membership.effectivePermissions).toHaveBeenCalledWith('u1', undefined, {
      fresh: true,
      bypassSecurityContext: true,
      excludeAdmin: true,
    });
  });

  it('в режиме администратора с надзором включает роль admin и серверные права (#2018)', async () => {
    const repo = { findProfileById: vi.fn(async () => PROFILE) };
    const membership = {
      effectivePermissions: vi.fn(async () => [Permission.CORE_ADMIN, Permission.TASK_CREATE]),
      effectiveRoles: vi.fn(async () => [{ id: 'r-adm', code: SystemRole.ADMIN }]),
      effectiveRoleIds: vi.fn(),
    };

    const identity = await new IdentityLoader(repo as never, membership as never).load(
      'u1',
      undefined,
      { adminMode: true, supervision: true },
    );

    expect(identity?.canElevateAdmin).toBe(true);
    expect(identity?.permissions).toContain(Permission.CORE_ADMIN);
    expect(identity?.permissions).toContain(Permission.PROJECT_VIEW_SECRET);
    expect(identity?.permissions).toContain(Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL);
    expect(membership.effectivePermissions).toHaveBeenCalledWith('u1', undefined, {
      fresh: true,
      bypassSecurityContext: true,
      excludeAdmin: false,
    });
  });

  it('нет сотрудника → null, права не запрашиваются', async () => {
    const repo = { findProfileById: vi.fn(async () => null) };
    const membership = {
      effectivePermissions: vi.fn(),
      effectiveRoles: vi.fn(),
      effectiveRoleIds: vi.fn(),
    };

    await expect(
      new IdentityLoader(repo as never, membership as never).load('u1'),
    ).resolves.toBeNull();
    expect(membership.effectivePermissions).not.toHaveBeenCalled();
  });

  it('транзакция прокидывается в оба чтения', async () => {
    const repo = { findProfileById: vi.fn(async () => PROFILE) };
    const membership = {
      effectivePermissions: vi.fn(async () => []),
      effectiveRoles: vi.fn(async () => []),
      effectiveRoleIds: vi.fn(),
    };

    await new IdentityLoader(repo as never, membership as never).load('u1', 'tx' as never);

    expect(repo.findProfileById).toHaveBeenCalledWith('u1', 'tx');
    expect(membership.effectivePermissions).toHaveBeenCalledWith('u1', 'tx', {
      fresh: true,
      bypassSecurityContext: true,
      excludeAdmin: true,
    });
  });
});
