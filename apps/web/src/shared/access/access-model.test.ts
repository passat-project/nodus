import { describe, expect, it } from 'vitest';
import type { Role } from '@nodus/contracts';
import { Permission, ui } from '@nodus/contracts';

import {
  canActorGrantPermission,
  catalogRows,
  isLockedRole,
  orderColumns,
  roleCell,
} from './access-model.js';

/** Чистая модель матрицы прав (#379): порядок столбцов, причины
 *  недоступности ячейки, состав строк «Автоматизации». */

const role = (overrides: Partial<Role> = {}): Role => ({
  id: 'role-1',
  code: 'employee',
  name: 'Сотрудник',
  description: null,
  isSystem: true,
  permissions: [],
  memberCount: 0,
  departmentCount: 0,
  preview: [],
  ...overrides,
});

const admin = role({ id: 'role-admin', code: 'admin', name: 'Администратор' });

describe('access-model (#379)', () => {
  it('orderColumns: администратор первым, остальные — в порядке сервера', () => {
    const head = role({ id: 'role-head', code: 'head' });
    const custom = role({ id: 'role-custom', code: 'gip' });
    expect(orderColumns([head, custom, admin]).map((item) => item.code)).toEqual([
      'admin',
      'head',
      'gip',
    ]);
  });

  it('isLockedRole: только код администратора', () => {
    expect(isLockedRole(admin)).toBe(true);
    expect(isLockedRole(role({ code: 'head' }))).toBe(false);
  });

  it('canActorGrantPermission: прямое владение и делегирование 3 операционных прав; серверные права надзора запрещены (#1918, #2018)', () => {
    expect(canActorGrantPermission([Permission.WORKFLOW_MANAGE], Permission.WORKFLOW_MANAGE)).toBe(
      true,
    );
    expect(canActorGrantPermission([], Permission.WORKFLOW_MANAGE)).toBe(false);
    expect(canActorGrantPermission([Permission.CORE_ADMIN], Permission.ABSENCE_APPROVE)).toBe(true);
    expect(
      canActorGrantPermission([Permission.CORE_ADMIN], Permission.CORRESPONDENCE_REGISTER),
    ).toBe(true);
    expect(canActorGrantPermission([Permission.CORE_ADMIN], Permission.PROJECT_CHANNEL_POST)).toBe(
      true,
    );
    // Серверные права надзора не выдаются через UI даже при наличии CORE_ADMIN или самого права.
    expect(
      canActorGrantPermission([Permission.CORE_ADMIN], Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL),
    ).toBe(false);
    expect(canActorGrantPermission([Permission.CORE_ADMIN], Permission.PROJECT_VIEW_SECRET)).toBe(
      false,
    );
    expect(
      canActorGrantPermission([Permission.PROJECT_VIEW_SECRET], Permission.PROJECT_VIEW_SECRET),
    ).toBe(false);
    // Неадминистратор с role.manage без core.admin не может выдать ни одно из делегируемых прав.
    expect(canActorGrantPermission([Permission.ROLE_MANAGE], Permission.PROJECT_CHANNEL_POST)).toBe(
      false,
    );
  });

  it('catalogRows("automation"): права в порядке матрицы (включая проекты #52)', () => {
    expect(catalogRows('automation').map((row) => row.id)).toEqual([
      Permission.WORKFLOW_MANAGE,
      Permission.CUSTOM_FIELD_MANAGE,
      Permission.DICTIONARY_MANAGE,
      Permission.PROJECT_SETUP_MANAGE,
    ]);
  });

  it('catalogRows("company", hiddenPermissions): скрывает права выключенных модулей (#1239)', () => {
    const hidden = new Set<Permission>([Permission.KB_SPACE_CREATE, Permission.KB_MANAGE_ALL]);
    const ids = catalogRows('company', hidden).map((row) => row.id);
    expect(ids).toContain(Permission.DIRECTORY_READ);
    expect(ids).toContain(Permission.ABSENCE_MANAGE);
    expect(ids).not.toContain(Permission.KB_SPACE_CREATE);
    expect(ids).not.toContain(Permission.KB_MANAGE_ALL);
  });

  describe('roleCell: приоритет причин недоступности', () => {
    const base = {
      permission: Permission.WORKFLOW_MANAGE,
      canManage: true,
      actorPermissions: [Permission.WORKFLOW_MANAGE],
      pending: false,
    };

    it('свободная ячейка: отмечено по данным, доступно', () => {
      const cell = roleCell({ ...base, role: role({ permissions: [base.permission] }) });
      expect(cell).toEqual({ granted: true, disabled: false });
    });

    it('заблокированный столбец администратора — первым приоритетом', () => {
      const cell = roleCell({
        ...base,
        role: role({ code: 'admin' }),
        pending: true,
        canManage: false,
      });
      expect(cell).toEqual({ granted: false, disabled: true, hint: ui.access.lockedHint });
    });

    it('только просмотр — вторым приоритетом', () => {
      const cell = roleCell({
        ...base,
        role: role(),
        canManage: false,
        actorPermissions: [],
        pending: true,
      });
      expect(cell).toEqual({ granted: false, disabled: true, hint: ui.access.readOnlyHint });
    });

    it('чужое право — только для НЕотмеченной ячейки', () => {
      const foreign = roleCell({ ...base, role: role(), actorPermissions: [] });
      expect(foreign).toEqual({ granted: false, disabled: true, hint: ui.access.notHeldHint });

      // Отзыв чужого права разрешён: ячейка отмечена — доступна.
      const revoke = roleCell({
        ...base,
        role: role({ permissions: [base.permission] }),
        actorPermissions: [],
      });
      expect(revoke).toEqual({ granted: true, disabled: false });

      // core.admin может выдавать 3 делегируемых операционных права (#1485, #1757, #2018),
      // а держатель role.manage без core.admin — нет.
      for (const perm of [
        Permission.ABSENCE_APPROVE,
        Permission.CORRESPONDENCE_REGISTER,
        Permission.PROJECT_CHANNEL_POST,
      ]) {
        expect(
          roleCell({
            ...base,
            permission: perm,
            role: role(),
            actorPermissions: [Permission.CORE_ADMIN, Permission.ROLE_MANAGE],
          }),
        ).toEqual({ granted: false, disabled: false });
        expect(
          roleCell({
            ...base,
            permission: perm,
            role: role(),
            actorPermissions: [Permission.ROLE_MANAGE],
          }),
        ).toEqual({ granted: false, disabled: true, hint: ui.access.notHeldHint });
      }
      // Право core.admin нельзя выдавать другим ролям даже самому администратору.
      expect(
        roleCell({
          ...base,
          permission: Permission.CORE_ADMIN,
          role: role(),
          actorPermissions: [Permission.CORE_ADMIN, Permission.ROLE_MANAGE],
        }),
      ).toEqual({ granted: false, disabled: true, hint: ui.access.notHeldHint });
    });

    it('запрос в полёте: недоступно и aria-busy, без подсказки', () => {
      const cell = roleCell({ ...base, role: role(), pending: true });
      expect(cell).toEqual({ granted: false, disabled: true, pending: true });
    });
  });
});
