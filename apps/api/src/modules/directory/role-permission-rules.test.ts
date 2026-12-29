import { describe, expect, it } from 'vitest';
import { Permission } from '@nodus/contracts';

import {
  addedRoleIds,
  catalogPermissions,
  isLockedRole,
  notHeld,
  permissionsDiff,
  rolesNotHeld,
  serverManagedPermissions,
  uniquePermissions,
} from './role-permission-rules.js';

/** Правила прав ролей (#379, ADR-0034, #2018): чистые функции, без I/O. */
describe('role-permission-rules', () => {
  it('заблокирована только роль «Администратор»', () => {
    expect(isLockedRole({ code: 'admin' })).toBe(true);
    expect(isLockedRole({ code: 'head' })).toBe(false);
  });

  it('notHeld возвращает недостающие права в порядке входа', () => {
    expect(
      notHeld([Permission.ROLE_MANAGE], [Permission.ROLE_MANAGE, Permission.CORE_ADMIN]),
    ).toEqual([Permission.CORE_ADMIN]);
    expect(notHeld([], [])).toEqual([]);
  });

  it('core.admin может делегировать 3 операционных права, а серверные права надзора не делегируются (#1485, #1757, #2018)', () => {
    const adminDelegable = [
      Permission.ABSENCE_APPROVE,
      Permission.CORRESPONDENCE_REGISTER,
      Permission.PROJECT_CHANNEL_POST,
    ];
    expect(notHeld([Permission.CORE_ADMIN, Permission.ROLE_MANAGE], adminDelegable)).toEqual([]);
    // Обычный держатель role.manage без core.admin по-прежнему не может делегировать права, которых у него нет.
    expect(notHeld([Permission.ROLE_MANAGE], adminDelegable)).toEqual(adminDelegable);
    // Серверные права надзора не делегируются даже при core.admin и отлавливаются serverManagedPermissions.
    expect(
      notHeld(
        [Permission.CORE_ADMIN, Permission.ROLE_MANAGE],
        [Permission.PROJECT_VIEW_SECRET, Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL],
      ),
    ).toEqual([Permission.PROJECT_VIEW_SECRET, Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL]);
    expect(
      serverManagedPermissions([
        Permission.TASK_CREATE,
        Permission.PROJECT_VIEW_SECRET,
        Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL,
      ]),
    ).toEqual([Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL, Permission.PROJECT_VIEW_SECRET]);
    // Неделегируемые права без владения всё ещё блокируются даже при core.admin.
    expect(notHeld([Permission.CORE_ADMIN], [Permission.WORKFLOW_MANAGE])).toEqual([
      Permission.WORKFLOW_MANAGE,
    ]);
  });

  it('permissionsDiff: добавленные и снятые', () => {
    expect(
      permissionsDiff(
        [Permission.TASK_CREATE, Permission.TASK_ASSIGN],
        [Permission.TASK_CREATE, Permission.WORKFLOW_MANAGE],
      ),
    ).toEqual({ added: [Permission.WORKFLOW_MANAGE], removed: [Permission.TASK_ASSIGN] });
  });

  it('uniquePermissions: без дублей, по алфавиту', () => {
    expect(
      uniquePermissions([
        Permission.WORKFLOW_MANAGE,
        Permission.TASK_CREATE,
        Permission.WORKFLOW_MANAGE,
      ]),
    ).toEqual([Permission.TASK_CREATE, Permission.WORKFLOW_MANAGE]);
  });

  it('catalogPermissions отбрасывает права вне каталога', () => {
    expect(catalogPermissions(['legacy.permission', Permission.DIRECTORY_READ])).toEqual([
      Permission.DIRECTORY_READ,
    ]);
  });

  it('addedRoleIds: только новые роли относительно снимка «до» (#490)', () => {
    expect(addedRoleIds(['r1', 'r2'], ['r2', 'r3', 'r1'])).toEqual(['r3']);
    expect(addedRoleIds([], ['r1'])).toEqual(['r1']);
    expect(addedRoleIds(['r1'], [])).toEqual([]);
  });

  it('rolesNotHeld: объединение прав набора ролей минус права актора, без дублей (#490)', () => {
    expect(
      rolesNotHeld(
        [Permission.TASK_CREATE],
        [
          [Permission.TASK_CREATE, Permission.CRM_MANAGE],
          [Permission.CRM_MANAGE, Permission.WORKFLOW_MANAGE],
        ],
      ),
    ).toEqual([Permission.CRM_MANAGE, Permission.WORKFLOW_MANAGE]);
    expect(rolesNotHeld([Permission.CRM_MANAGE], [[Permission.CRM_MANAGE]])).toEqual([]);
    expect(rolesNotHeld([], [])).toEqual([]);
  });
});
