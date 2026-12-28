import { Permission } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
  checkTypeVisibleFor,
  computeTaskVisibilityScope,
  listNonPublicTaskTypeIds,
  listRestrictedTaskTypeIds,
  mapTaskTypeIdsByStageIds,
} from './process-catalog-visibility.helper.js';

/** UUID ролей для валидного прохождения `processTypeAccessSchema`. */
const ROLE_LEAD = '11111111-1111-4111-8111-111111111101';
const ROLE_OTHER = '11111111-1111-4111-8111-111111111102';
const ROLE_STAFF = '11111111-1111-4111-8111-111111111103';

/** Фабрика строки типа процесса для тестов видимости и сопоставления со стадиями. */
function makeTypeRow(
  id: string,
  opts: {
    config?: unknown;
    archivedAt?: Date | null;
    creatable?: boolean;
  } = {},
) {
  return {
    id,
    code: `code.${id}`,
    name: `Тип ${id}`,
    category: 'task',
    direction: null,
    icon: 'square-check',
    color: 'neutral',
    description: '',
    creatable: opts.creatable ?? true,
    isSystem: false,
    sortOrder: 0,
    archivedAt: opts.archivedAt ?? null,
    config: opts.config ?? {},
  };
}

/** Создаёт мок `RoleMembershipReader` с указанными ролями пользователя. */
function makeMembership(roles: { id: string; code: string }[] = []) {
  return { effectiveRoles: vi.fn(async () => roles) };
}

describe('process-catalog-visibility.helper (#437, #469)', () => {
  it('computeTaskVisibilityScope без restricted типов не запрашивает роли пользователя', async () => {
    const types = {
      list: vi.fn(async () => [
        makeTypeRow('t-pub', {
          config: { access: { view: null, create: null, taskVisibility: 'project' } },
        }),
      ]),
    };
    const membership = makeMembership();

    const scope = await computeTaskVisibilityScope(types as never, membership as never, 'u-1');
    expect(scope).toEqual({ restrictedTypeIds: [], allowedRestrictedTypeIds: [] });
    expect(types.list).toHaveBeenCalledWith('include', 'task');
    expect(membership.effectiveRoles).not.toHaveBeenCalled();
  });

  it('computeTaskVisibilityScope разделяет разрешённые и скрытые restricted типы для субъекта', async () => {
    const types = {
      list: vi.fn(async () => [
        makeTypeRow('t-allowed-role', {
          archivedAt: new Date(),
          config: {
            access: {
              view: null,
              create: null,
              taskVisibility: 'restricted',
              taskVisibilityRoles: [ROLE_LEAD],
            },
          },
        }),
        makeTypeRow('t-denied', {
          config: {
            access: {
              view: null,
              create: null,
              taskVisibility: 'restricted',
              taskVisibilityRoles: [ROLE_OTHER],
            },
          },
        }),
      ]),
    };
    const membership = makeMembership([{ id: ROLE_LEAD, code: 'lead' }]);

    const scope = await computeTaskVisibilityScope(types as never, membership as never, 'u-1');
    expect(scope).toEqual({
      restrictedTypeIds: ['t-denied'],
      allowedRestrictedTypeIds: ['t-allowed-role'],
    });
  });

  it('computeTaskVisibilityScope: кастомная роль с парой task.view_all + task.manage_any видит restricted-типы, а только task.view_all — нет (#1961)', async () => {
    const types = {
      list: vi.fn(async () => [
        makeTypeRow('t-restricted', {
          config: {
            access: {
              view: null,
              create: null,
              taskVisibility: 'restricted',
              taskVisibilityRoles: [ROLE_OTHER],
            },
          },
        }),
      ]),
    };

    const fullTaskAdmin = {
      effectiveRoles: vi.fn(async () => [{ id: ROLE_LEAD, code: 'custom_admin' }]),
      effectivePermissions: vi.fn(async () => [
        Permission.TASK_VIEW_ALL,
        Permission.TASK_MANAGE_ANY,
      ]),
    };
    await expect(
      computeTaskVisibilityScope(types as never, fullTaskAdmin as never, 'u-admin'),
    ).resolves.toEqual({
      restrictedTypeIds: [],
      allowedRestrictedTypeIds: ['t-restricted'],
    });

    const viewOnly = {
      effectiveRoles: vi.fn(async () => [{ id: ROLE_LEAD, code: 'analyst' }]),
      effectivePermissions: vi.fn(async () => [Permission.TASK_VIEW_ALL]),
    };
    await expect(
      computeTaskVisibilityScope(types as never, viewOnly as never, 'u-analyst'),
    ).resolves.toEqual({
      restrictedTypeIds: ['t-restricted'],
      allowedRestrictedTypeIds: [],
    });
  });

  it('listRestrictedTaskTypeIds и listNonPublicTaskTypeIds учитывают restricted и непустой access.view', async () => {
    const types = {
      list: vi.fn(async () => [
        makeTypeRow('t-public', {
          config: { access: { view: null, create: null, taskVisibility: 'project' } },
        }),
        makeTypeRow('t-view-only', {
          config: { access: { view: [ROLE_STAFF], create: null, taskVisibility: 'project' } },
        }),
        makeTypeRow('t-restricted', {
          archivedAt: new Date(),
          config: { access: { view: null, create: null, taskVisibility: 'restricted' } },
        }),
      ]),
    };

    expect(await listRestrictedTaskTypeIds(types as never)).toEqual(['t-restricted']);
    expect(await listNonPublicTaskTypeIds(types as never)).toEqual(['t-view-only', 't-restricted']);
  });

  it('checkTypeVisibleFor отклоняет отсутствующий/архивный тип и проверяет доступ живого типа', async () => {
    const membership = makeMembership([{ id: ROLE_STAFF, code: 'staff' }]);
    const findById = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(makeTypeRow('t-arch', { archivedAt: new Date() }))
      .mockResolvedValueOnce(
        makeTypeRow('t-deny', { config: { access: { view: [ROLE_OTHER], create: null } } }),
      )
      .mockResolvedValueOnce(
        makeTypeRow('t-ok', { config: { access: { view: [ROLE_STAFF], create: null } } }),
      );
    const types = { findById };

    expect(await checkTypeVisibleFor(types as never, membership as never, 't-none', 'u-1')).toBe(
      false,
    );
    expect(await checkTypeVisibleFor(types as never, membership as never, 't-arch', 'u-1')).toBe(
      false,
    );
    expect(membership.effectiveRoles).not.toHaveBeenCalled();

    expect(await checkTypeVisibleFor(types as never, membership as never, 't-deny', 'u-1')).toBe(
      false,
    );
    expect(await checkTypeVisibleFor(types as never, membership as never, 't-ok', 'u-1')).toBe(
      true,
    );
  });

  it('mapTaskTypeIdsByStageIds не ходит в БД на пустом входе и маппит стадии к 1:N типам маршрута', async () => {
    const types = {
      workflowMap: vi.fn(
        async () =>
          new Map([
            ['type-1', 'wf-1'],
            ['type-2', 'wf-1'],
          ]),
      ),
    };
    const workflows = {
      stagesByIds: vi.fn(async () => [
        { id: 's-1', workflowId: 'wf-1' },
        { id: 's-orphan', workflowId: 'wf-missing' },
      ]),
    };

    const empty = await mapTaskTypeIdsByStageIds(types as never, workflows as never, []);
    expect(empty.size).toBe(0);
    expect(workflows.stagesByIds).not.toHaveBeenCalled();

    const mapped = await mapTaskTypeIdsByStageIds(types as never, workflows as never, [
      's-1',
      's-1',
      's-orphan',
    ]);
    expect(workflows.stagesByIds).toHaveBeenCalledWith(['s-1', 's-orphan']);
    expect([...mapped.entries()]).toEqual([['s-1', ['type-1', 'type-2']]]);
  });
});
