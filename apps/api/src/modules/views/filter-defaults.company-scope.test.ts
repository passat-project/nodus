import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, SystemRole, type AuthUser } from '@nodus/contracts';

import { FilterDefaultsService } from './filter-defaults.service.js';

const U_ADMIN = '00000000-0000-4000-8000-000000000001';
const U_EMP = '00000000-0000-4000-8000-000000000002';
const V_OTHER_KEY = '00000000-0000-4000-8000-000000000103';
const V_ENTITY_WIDE = '00000000-0000-4000-8000-000000000104';
const V_TASKS_SHORT = '00000000-0000-4000-8000-000000000105';
const V_EMP_ACTIVE = '00000000-0000-4000-8000-000000000106';

const admin = { id: U_ADMIN, permissions: [] } as unknown as AuthUser;
const emp = { id: U_EMP, permissions: [] } as unknown as AuthUser;

/** Собирает изолированное окружение `FilterDefaultsService` для тестов совместимости `viewKey`. */
function makeScopeHarness() {
  let companyRow: {
    viewKey: string;
    defaultViewId: string | null;
    defaultBuiltinId: string | null;
    visibleFieldsJson: string[] | null;
    defaultsEpoch: number;
    fieldsEpoch: number;
    updatedBy: string;
    updatedAt: Date;
  } | null = null;

  const viewsMap = new Map([
    [
      V_OTHER_KEY,
      {
        id: V_OTHER_KEY,
        level: 'company',
        scopeKind: 'journal',
        entity: 'task',
        viewKey: 'tasks.kanban',
      },
    ],
    [
      V_ENTITY_WIDE,
      {
        id: V_ENTITY_WIDE,
        level: 'company',
        scopeKind: 'journal',
        entity: 'task',
        viewKey: null,
      },
    ],
    [
      V_TASKS_SHORT,
      {
        id: V_TASKS_SHORT,
        level: 'company',
        scopeKind: 'journal',
        entity: 'task',
        viewKey: 'tasks',
      },
    ],
    [
      V_EMP_ACTIVE,
      {
        id: V_EMP_ACTIVE,
        level: 'company',
        scopeKind: 'journal',
        entity: 'employee',
        viewKey: 'directory.employees',
      },
    ],
  ]);

  const defaultsRepo = {
    findCompanyDefault: vi.fn(async () => companyRow),
    findUserPref: vi.fn(async () => null),
    upsertUserPref: vi.fn(async () => null),
    applyCompanyDefaults: vi.fn(async (p: Record<string, unknown>) => {
      companyRow = {
        viewKey: p.viewKey as string,
        defaultViewId: (p.defaultViewId as string | null) ?? null,
        defaultBuiltinId: (p.defaultBuiltinId as string | null) ?? null,
        visibleFieldsJson: null,
        defaultsEpoch: (companyRow?.defaultsEpoch ?? 1) + 1,
        fieldsEpoch: 1,
        updatedBy: p.updatedBy as string,
        updatedAt: new Date(),
      };
      return companyRow;
    }),
  };

  const viewsRepo = { findById: vi.fn(async (id: string) => viewsMap.get(id) ?? null) };
  const viewsService = {
    listForWorkspace: vi.fn(async (_actor: AuthUser, q: { entity: string }) =>
      q.entity === 'employee'
        ? [{ id: V_EMP_ACTIVE, name: 'Только активные', entity: 'employee', level: 'company' }]
        : [
            { id: V_ENTITY_WIDE, name: 'На всю сущность', entity: 'task', level: 'company' },
            { id: V_TASKS_SHORT, name: 'Задачи', entity: 'task', level: 'company' },
          ],
    ),
    canViewById: vi.fn(async () => true),
  };
  const txRunner = { run: vi.fn(async <T>(fn: (tx: unknown) => Promise<T>) => fn({})) };
  const roles = {
    effectiveRoles: vi.fn(async (uid: string) =>
      uid === U_ADMIN
        ? [{ id: 'r-admin', code: SystemRole.ADMIN }]
        : [{ id: 'r-emp', code: 'employee' }],
    ),
  };

  return new FilterDefaultsService(
    defaultsRepo as never,
    viewsRepo as never,
    viewsService as never,
    txRunner as never,
    roles as never,
  );
}

describe('FilterDefaultsService — совместимость viewKey и directory.employees (#1744)', () => {
  it('отклоняет company-вид от несовместимого viewKey (422) и разрешает viewKey: null / tasks', async () => {
    const svc = makeScopeHarness();

    await expect(
      svc.applyForAll(admin, {
        viewKey: 'tasks.list',
        entity: 'task',
        applyDefaultFilter: true,
        defaultViewId: V_OTHER_KEY,
        applyVisibleFields: false,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.LIST_FIELD_INVALID, httpStatus: 422 });

    const wide = await svc.applyForAll(admin, {
      viewKey: 'tasks.list',
      entity: 'task',
      applyDefaultFilter: true,
      defaultViewId: V_ENTITY_WIDE,
      applyVisibleFields: false,
    });
    expect(wide.effectivePin).toEqual({ kind: 'view', viewId: V_ENTITY_WIDE });

    const shortKey = await svc.applyForAll(admin, {
      viewKey: 'tasks.list',
      entity: 'task',
      applyDefaultFilter: true,
      defaultViewId: V_TASKS_SHORT,
      applyVisibleFields: false,
    });
    expect(shortKey.effectivePin).toEqual({ kind: 'view', viewId: V_TASKS_SHORT });
  });

  it('применяет общий фильтр сотрудников directory.employees для других пользователей', async () => {
    const svc = makeScopeHarness();

    await svc.applyForAll(admin, {
      viewKey: 'directory.employees',
      entity: 'employee',
      applyDefaultFilter: true,
      defaultViewId: V_EMP_ACTIVE,
      applyVisibleFields: false,
    });
    const empWs = await svc.workspace(emp, {
      viewKey: 'directory.employees',
      entity: 'employee',
    });
    expect(empWs.effectivePin).toEqual({ kind: 'view', viewId: V_EMP_ACTIVE });
    expect(empWs.companyDefaultsMeta.defaultsEpoch).toBe(2);
  });
});
