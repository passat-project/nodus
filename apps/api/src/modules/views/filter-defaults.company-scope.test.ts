import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, SystemRole, type AuthUser } from '@nodus/contracts';

import { FilterDefaultsService } from './filter-defaults.service.js';

const U_ADMIN = '00000000-0000-4000-8000-000000000001';
const U_EMP = '00000000-0000-4000-8000-000000000002';
const V_OTHER_KEY = '00000000-0000-4000-8000-000000000103';
const V_ENTITY_WIDE = '00000000-0000-4000-8000-000000000104';
const V_TASKS_SHORT = '00000000-0000-4000-8000-000000000105';
const V_EMP_ACTIVE = '00000000-0000-4000-8000-000000000106';
const TYPE_OVERTIME = '00000000-0000-4000-8000-000000000201';
const TYPE_INVOICE = '00000000-0000-4000-8000-000000000202';
const V_OVERTIME_LIST = '00000000-0000-4000-8000-000000000203';
const V_OVERTIME_KANBAN = '00000000-0000-4000-8000-000000000204';
const V_INVOICE_LIST = '00000000-0000-4000-8000-000000000205';

const admin = { id: U_ADMIN, permissions: [] } as unknown as AuthUser;
const emp = { id: U_EMP, permissions: [] } as unknown as AuthUser;

/** Собирает изолированное окружение `FilterDefaultsService` для тестов совместимости `viewKey`. */
function makeScopeHarness() {
  const companyByKey = new Map<
    string,
    {
      viewKey: string;
      defaultViewId: string | null;
      defaultBuiltinId: string | null;
      visibleFieldsJson: string[] | null;
      defaultsEpoch: number;
      fieldsEpoch: number;
      updatedBy: string;
      updatedAt: Date;
    }
  >();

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
    [
      V_OVERTIME_LIST,
      {
        id: V_OVERTIME_LIST,
        level: 'company',
        scopeKind: 'journal',
        entity: 'task',
        viewKey: `tasks.list.type.${TYPE_OVERTIME}`,
      },
    ],
    [
      V_OVERTIME_KANBAN,
      {
        id: V_OVERTIME_KANBAN,
        level: 'company',
        scopeKind: 'journal',
        entity: 'task',
        viewKey: `tasks.kanban.type.${TYPE_OVERTIME}`,
      },
    ],
    [
      V_INVOICE_LIST,
      {
        id: V_INVOICE_LIST,
        level: 'company',
        scopeKind: 'journal',
        entity: 'task',
        viewKey: `tasks.list.type.${TYPE_INVOICE}`,
      },
    ],
  ]);

  const defaultsRepo = {
    findCompanyDefault: vi.fn(async (viewKey: string) => companyByKey.get(viewKey) ?? null),
    findUserPref: vi.fn(async () => null),
    upsertUserPref: vi.fn(async () => null),
    applyCompanyDefaults: vi.fn(async (p: Record<string, unknown>) => {
      const vk = p.viewKey as string;
      const prev = companyByKey.get(vk);
      const next = {
        viewKey: vk,
        defaultViewId: (p.defaultViewId as string | null) ?? null,
        defaultBuiltinId: (p.defaultBuiltinId as string | null) ?? null,
        visibleFieldsJson: null,
        defaultsEpoch: (prev?.defaultsEpoch ?? 1) + 1,
        fieldsEpoch: 1,
        updatedBy: p.updatedBy as string,
        updatedAt: new Date(),
      };
      companyByKey.set(vk, next);
      return next;
    }),
  };

  const viewsRepo = { findById: vi.fn(async (id: string) => viewsMap.get(id) ?? null) };
  const viewsService = {
    listForWorkspace: vi.fn(async (_actor: AuthUser, q: { entity: string; viewKey: string }) =>
      [...viewsMap.values()]
        .filter(
          (v) =>
            v.entity === q.entity &&
            (v.viewKey === null ||
              v.viewKey === q.viewKey ||
              (q.entity === 'task' && v.viewKey === 'tasks')),
        )
        .map((v) => ({ id: v.id, name: v.id, entity: v.entity, level: v.level })),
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

  it('per-type корпоративные дефолты tasks.list.type.<id> и tasks.kanban.type.<id> изолированы (#1925)', async () => {
    const svc = makeScopeHarness();
    const overtimeListKey = `tasks.list.type.${TYPE_OVERTIME}`;
    const overtimeKanbanKey = `tasks.kanban.type.${TYPE_OVERTIME}`;
    const invoiceListKey = `tasks.list.type.${TYPE_INVOICE}`;

    // Вид от «Счёта на оплату» нельзя закрепить на «Переработки» или на общий «Все типы» (422).
    await expect(
      svc.applyForAll(admin, {
        viewKey: overtimeListKey,
        entity: 'task',
        applyDefaultFilter: true,
        defaultViewId: V_INVOICE_LIST,
        applyVisibleFields: false,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.LIST_FIELD_INVALID, httpStatus: 422 });
    await expect(
      svc.applyForAll(admin, {
        viewKey: 'tasks.list',
        entity: 'task',
        applyDefaultFilter: true,
        defaultViewId: V_OVERTIME_LIST,
        applyVisibleFields: false,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.LIST_FIELD_INVALID, httpStatus: 422 });

    // Закрепляем отдельные виды для списка и канбана переработок.
    await svc.applyForAll(admin, {
      viewKey: overtimeListKey,
      entity: 'task',
      applyDefaultFilter: true,
      defaultViewId: V_OVERTIME_LIST,
      applyVisibleFields: false,
    });
    await svc.applyForAll(admin, {
      viewKey: overtimeKanbanKey,
      entity: 'task',
      applyDefaultFilter: true,
      defaultViewId: V_OVERTIME_KANBAN,
      applyVisibleFields: false,
    });

    const empOvertimeList = await svc.workspace(emp, { viewKey: overtimeListKey, entity: 'task' });
    const empOvertimeKanban = await svc.workspace(emp, {
      viewKey: overtimeKanbanKey,
      entity: 'task',
    });
    const empAllTypesList = await svc.workspace(emp, { viewKey: 'tasks.list', entity: 'task' });
    const empInvoiceList = await svc.workspace(emp, { viewKey: invoiceListKey, entity: 'task' });

    expect(empOvertimeList.effectivePin).toEqual({ kind: 'view', viewId: V_OVERTIME_LIST });
    expect(empOvertimeKanban.effectivePin).toEqual({ kind: 'view', viewId: V_OVERTIME_KANBAN });
    // Общий список и другой тип сохраняют системный дефолт без примеси переработок.
    expect(empAllTypesList.effectivePin).toEqual({ kind: 'builtin', builtinId: 'recent_14d' });
    expect(empInvoiceList.effectivePin).toEqual({ kind: 'builtin', builtinId: 'recent_14d' });
  });
});
