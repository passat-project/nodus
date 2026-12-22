import { describe, expect, it, vi } from 'vitest';
import {
  BUILTIN_TASK_RECENT_14D_ID,
  ErrorCode,
  SystemRole,
  VIEWS_EVENTS,
  type AuthUser,
} from '@nodus/contracts';

import { FilterDefaultsService } from './filter-defaults.service.js';

const U_ADMIN = '00000000-0000-4000-8000-000000000001';
const U_EMP = '00000000-0000-4000-8000-000000000002';
const V_COMPANY = '00000000-0000-4000-8000-000000000101';
const V_PERSONAL = '00000000-0000-4000-8000-000000000102';

const admin = { id: U_ADMIN, permissions: [] } as unknown as AuthUser;
const emp = { id: U_EMP, permissions: [] } as unknown as AuthUser;

function makeHarness() {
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

  const userPrefs = new Map<
    string,
    {
      userId: string;
      viewKey: string;
      pinnedViewId: string | null;
      pinnedBuiltinId: string | null;
      visibleFieldsJson: string[] | null;
      pinnedEpoch: number;
      fieldsEpoch: number;
      updatedAt: Date;
    }
  >();

  const defaultsRepo = {
    findCompanyDefault: vi.fn(async () => companyRow),
    findUserPref: vi.fn(async (uid: string, vk: string) => userPrefs.get(`${uid}:${vk}`) ?? null),
    upsertUserPref: vi.fn(async (p: Record<string, unknown>) => {
      const k = `${p.userId as string}:${p.viewKey as string}`;
      const cur = userPrefs.get(k) ?? {
        userId: p.userId as string,
        viewKey: p.viewKey as string,
        pinnedViewId: null,
        pinnedBuiltinId: null,
        visibleFieldsJson: null,
        pinnedEpoch: 0,
        fieldsEpoch: 0,
        updatedAt: new Date(),
      };
      if (p.hasPinned) {
        const pin = p.pinned as
          { kind: 'view'; viewId: string } | { kind: 'builtin'; builtinId: string } | null;
        cur.pinnedViewId = pin?.kind === 'view' ? pin.viewId : null;
        cur.pinnedBuiltinId = pin?.kind === 'builtin' ? pin.builtinId : null;
        cur.pinnedEpoch = p.pinnedEpoch as number;
      }
      if (p.hasVisibleFields) {
        cur.visibleFieldsJson = (p.visibleFields as string[] | null) ?? null;
        cur.fieldsEpoch = p.fieldsEpoch as number;
      }
      userPrefs.set(k, cur);
      return cur;
    }),
    applyCompanyDefaults: vi.fn(async (p: Record<string, unknown>) => {
      if (!companyRow) {
        companyRow = {
          viewKey: p.viewKey as string,
          defaultViewId: p.applyDefaultFilter ? ((p.defaultViewId as string | null) ?? null) : null,
          defaultBuiltinId: p.applyDefaultFilter
            ? ((p.defaultBuiltinId as string | null) ?? null)
            : null,
          visibleFieldsJson: p.applyVisibleFields
            ? ((p.visibleFields as string[] | null) ?? null)
            : null,
          defaultsEpoch: p.applyDefaultFilter ? 2 : 1,
          fieldsEpoch: p.applyVisibleFields ? 2 : 1,
          updatedBy: p.updatedBy as string,
          updatedAt: new Date(),
        };
      } else {
        if (p.applyDefaultFilter) {
          companyRow.defaultViewId = (p.defaultViewId as string | null) ?? null;
          companyRow.defaultBuiltinId = (p.defaultBuiltinId as string | null) ?? null;
          companyRow.defaultsEpoch += 1;
        }
        if (p.applyVisibleFields) {
          companyRow.visibleFieldsJson = (p.visibleFields as string[] | null) ?? null;
          companyRow.fieldsEpoch += 1;
        }
      }
      return companyRow;
    }),
  };

  const viewsRepo = {
    findById: vi.fn(async (id: string) => {
      if (id === V_COMPANY)
        return {
          id: V_COMPANY,
          level: 'company',
          scopeKind: 'journal',
          entity: 'task',
          viewKey: 'tasks.list',
        };
      if (id === V_PERSONAL)
        return {
          id: V_PERSONAL,
          level: 'personal',
          scopeKind: 'journal',
          entity: 'task',
          viewKey: 'tasks.list',
        };
      return null;
    }),
  };
  const viewsService = {
    listForWorkspace: vi.fn(async () => [
      { id: V_COMPANY, name: 'Общий', entity: 'task', level: 'company' },
      { id: V_PERSONAL, name: 'Личный', entity: 'task', level: 'personal' },
    ]),
    canViewById: vi.fn(async (actor: { id: string }, vid: string) => {
      if (vid === V_COMPANY) return true;
      return vid === V_PERSONAL && actor.id === U_EMP;
    }),
  };
  const txRunner = { run: vi.fn(async <T>(fn: (tx: unknown) => Promise<T>) => fn({})) };
  const roles = {
    effectiveRoles: vi.fn(async (uid: string) =>
      uid === U_ADMIN
        ? [{ id: 'r-admin', code: SystemRole.ADMIN }]
        : [{ id: 'r-emp', code: 'employee' }],
    ),
  };
  const events = { emit: vi.fn(async () => undefined) };

  const svc = new FilterDefaultsService(
    defaultsRepo as never,
    viewsRepo as never,
    viewsService as never,
    txRunner as never,
    roles as never,
    events as never,
  );
  return { svc, events };
}

describe('FilterDefaultsService — эпохи, безопасность и IDOR (I-F2, I-F5, #1319)', () => {
  it('из коробки для tasks.list активен встроенный recent_14d; начальная эпоха 2 перебивает старую личную скрепку', async () => {
    const { svc, events } = makeHarness();

    const initial = await svc.workspace(emp, { viewKey: 'tasks.list', entity: 'task' });
    expect(initial.effectivePin).toEqual({
      kind: 'builtin',
      builtinId: BUILTIN_TASK_RECENT_14D_ID,
    });
    expect(initial.canManageCompanyDefaults).toBe(false);

    // Сотрудник закрепляет личный фильтр до первого админского дефолта (pinnedEpoch = 1).
    const afterPin = await svc.upsertUserPref(emp, 'tasks.list', {
      entity: 'task',
      pinned: { kind: 'view', viewId: V_PERSONAL },
    });
    expect(afterPin.effectivePin).toEqual({ kind: 'view', viewId: V_PERSONAL });

    // Админ впервые применяет корпоративный фильтр для всех → эпоха становится 2!
    const applied = await svc.applyForAll(admin, {
      viewKey: 'tasks.list',
      entity: 'task',
      applyDefaultFilter: true,
      defaultViewId: V_COMPANY,
      applyVisibleFields: true,
      visibleFields: ['stage', 'assignee', 'deadline'],
    });
    expect(applied.companyDefaultsMeta.defaultsEpoch).toBe(2);
    expect(events.emit).toHaveBeenCalledWith(
      expect.anything(),
      VIEWS_EVENTS.COMPANY_FILTERS_CHANGED,
      expect.objectContaining({ kind: 'defaults' }),
      expect.objectContaining({ actorId: U_ADMIN }),
    );

    // У сотрудника старая личная скрепка (эпоха 1 < 2) перебита на V_COMPANY + новые поля!
    const empAfter = await svc.workspace(emp, { viewKey: 'tasks.list', entity: 'task' });
    expect(empAfter.effectivePin).toEqual({ kind: 'view', viewId: V_COMPANY });
    expect(empAfter.effectiveVisibleFields).toEqual(['stage', 'assignee', 'deadline']);

    // Сотрудник явно открепляет фильтр (pinned: null) — не трогая visibleFields (выборочный UPSERT).
    const unpinned = await svc.upsertUserPref(emp, 'tasks.list', {
      entity: 'task',
      pinned: null,
    });
    expect(unpinned.effectivePin).toBeNull();
    expect(unpinned.effectiveVisibleFields).toEqual(['stage', 'assignee', 'deadline']);
  });

  it('403 не-админу на applyForAll, 422 на personal defaultViewId, 404 на чужой pinnedViewId', async () => {
    const { svc } = makeHarness();

    await expect(
      svc.applyForAll(emp, {
        viewKey: 'tasks.list',
        entity: 'task',
        applyDefaultFilter: true,
        defaultViewId: V_COMPANY,
        applyVisibleFields: false,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

    await expect(
      svc.applyForAll(admin, {
        viewKey: 'tasks.list',
        entity: 'task',
        applyDefaultFilter: true,
        defaultViewId: V_PERSONAL,
        applyVisibleFields: false,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.LIST_FIELD_INVALID, httpStatus: 422 });

    await expect(
      svc.upsertUserPref(admin, 'tasks.list', {
        entity: 'task',
        pinned: { kind: 'view', viewId: V_PERSONAL },
      }),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });

  it('админ может сбросить системный дефолт Задач recent_14d в null (defaultsEpoch >= 2 не откатывается)', async () => {
    const { svc } = makeHarness();
    const reset = await svc.applyForAll(admin, {
      viewKey: 'tasks.list',
      entity: 'task',
      applyDefaultFilter: true,
      defaultViewId: null,
      defaultBuiltinId: null,
      applyVisibleFields: false,
    });
    expect(reset.companyDefaultsMeta.defaultsEpoch).toBe(2);
    expect(reset.effectivePin).toBeNull();
    const empWs = await svc.workspace(emp, { viewKey: 'tasks.list', entity: 'task' });
    expect(empWs.effectivePin).toBeNull();
  });
});
