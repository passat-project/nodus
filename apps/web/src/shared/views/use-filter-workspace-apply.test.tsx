// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FilterWorkspaceResponse, SavedView } from '@nodus/contracts';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api-client.js', () => ({ api: mocks.api }));

import { PartialApplyDefaultError } from './use-filter-workspace-mutations.js';
import { useFilterWorkspace } from './use-filter-workspace.js';

const PERSONAL_VIEW: SavedView = {
  id: '00000000-0000-0000-0000-000000000102',
  name: 'Мой фильтр',
  entity: 'employee',
  scope: { kind: 'journal', viewKey: 'directory.employees' },
  level: 'personal',
  filter: [],
  includeColumns: false,
  sort: [],
  totals: [],
  columns: [],
  createdAt: '2026-12-01T00:00:00.000Z',
  createdBy: null,
};

/** Создаёт обёртку `QueryClientProvider` для `renderHook`. */
function makeWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
}

describe('useFilterWorkspace — applyDefaultsForAll и setAsDefault (#1744)', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('saveFilter({ forAll, setAsDefault }) и applyDefaultsForAll надёжно фиксируют общий фильтр без сброса в null', async () => {
    const CREATED_ID = '00000000-0000-4000-8000-000000000301';
    const PROMOTED_ID = PERSONAL_VIEW.id;
    const wsData: FilterWorkspaceResponse = {
      viewKey: 'directory.employees',
      entity: 'employee',
      views: [PERSONAL_VIEW],
      effectivePin: null,
      effectiveVisibleFields: ['status'],
      companyDefaultsMeta: {
        defaultsEpoch: 1,
        fieldsEpoch: 1,
        defaultPin: null,
        visibleFields: null,
        updatedAt: null,
      },
      canManageCompanyDefaults: true,
    };
    const applyCalls: unknown[] = [];
    const patchCalls: unknown[] = [];
    mocks.api.mockImplementation(
      async (path: string, init?: { method?: string; body?: unknown }) => {
        if (path.startsWith('/views/workspace')) return wsData;
        if (path === '/views' && init?.method === 'POST') {
          return { ...PERSONAL_VIEW, id: CREATED_ID, level: 'company' };
        }
        if (path.startsWith('/views/') && init?.method === 'PATCH') {
          patchCalls.push(init.body);
          return { ...PERSONAL_VIEW, id: PROMOTED_ID, level: 'company' };
        }
        if (path === '/views/company-defaults/apply' && init?.method === 'POST') {
          applyCalls.push(init.body);
          return {
            ...wsData,
            companyDefaultsMeta: { ...wsData.companyDefaultsMeta, defaultsEpoch: 2 },
          };
        }
        return undefined;
      },
    );

    const { result } = renderHook(
      () =>
        useFilterWorkspace({
          viewKey: 'directory.employees',
          entity: 'employee',
          defs: [{ id: 'status', label: 'Статус', type: 'select', options: [], match: () => true }],
        }),
      { wrapper: makeWrapper() },
    );
    await waitFor(() => {
      expect(result.current.views).toHaveLength(1);
      // Ждём завершения синхронизации `syncPin` с серверным `effectivePin: null` (устраняет флак под нагрузкой).
      expect(result.current.activeBuiltinId).toBeNull();
    });

    // Отказ при попытке применить несохранённый фильтр без имени/allowClearDefault (никакого молчаливого null).
    await expect(
      result.current.applyDefaultsForAll({ applyDefaultFilter: true, applyVisibleFields: false }),
    ).rejects.toThrow();
    expect(applyCalls).toHaveLength(0);

    // Сохранение несохранённых условий через newCompanyViewName -> POST /views (company) -> apply с defaultViewId.
    await act(async () => {
      await result.current.applyDefaultsForAll({
        applyDefaultFilter: true,
        applyVisibleFields: false,
        newCompanyViewName: 'Только активные',
        treeOverride: {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'status', op: 'eq', value: 'active' }],
        },
      });
    });
    expect(applyCalls[0]).toMatchObject({
      viewKey: 'directory.employees',
      entity: 'employee',
      applyDefaultFilter: true,
      defaultViewId: CREATED_ID,
      defaultBuiltinId: null,
    });

    // Повышение личного фильтра до общего перед закреплением по умолчанию.
    await act(async () => {
      await result.current.applyDefaultsForAll({
        applyDefaultFilter: true,
        applyVisibleFields: false,
        targetViewId: PROMOTED_ID,
        promoteActivePersonalView: true,
      });
    });
    expect(patchCalls[0]).toMatchObject({ level: 'company' });
    expect(applyCalls[1]).toMatchObject({
      defaultViewId: PROMOTED_ID,
      defaultBuiltinId: null,
    });

    // Сохранение в один шаг: «Для всех сотрудников» + «Сделать фильтром по умолчанию».
    await act(async () => {
      await result.current.saveFilter({ name: 'Активные', forAll: true, setAsDefault: true });
    });
    expect(applyCalls[2]).toMatchObject({
      defaultViewId: CREATED_ID,
      defaultBuiltinId: null,
      applyVisibleFields: false,
    });
  });

  it('при сбое шага applyForAll бросает PartialApplyDefaultError с созданным видом (защита от дублей)', async () => {
    const CREATED_ID = '00000000-0000-4000-8000-000000000302';
    const wsData: FilterWorkspaceResponse = {
      viewKey: 'directory.employees',
      entity: 'employee',
      views: [],
      effectivePin: null,
      effectiveVisibleFields: ['status'],
      companyDefaultsMeta: {
        defaultsEpoch: 1,
        fieldsEpoch: 1,
        defaultPin: null,
        visibleFields: null,
        updatedAt: null,
      },
      canManageCompanyDefaults: true,
    };
    mocks.api.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path.startsWith('/views/workspace')) return wsData;
      if (path === '/views' && init?.method === 'POST') {
        return { ...PERSONAL_VIEW, id: CREATED_ID, level: 'company' };
      }
      if (path === '/views/company-defaults/apply') {
        throw new Error('network error');
      }
      return undefined;
    });

    const { result } = renderHook(
      () =>
        useFilterWorkspace({
          viewKey: 'directory.employees',
          entity: 'employee',
          defs: [{ id: 'status', label: 'Статус', type: 'select', options: [], match: () => true }],
        }),
      { wrapper: makeWrapper() },
    );
    await waitFor(() => expect(result.current.isLoadingWorkspace).toBe(false));

    let caught: unknown;
    await act(async () => {
      try {
        await result.current.saveFilter({ name: 'Активные', forAll: true, setAsDefault: true });
      } catch (err) {
        caught = err;
      }
    });
    expect(caught).toBeInstanceOf(PartialApplyDefaultError);
    expect((caught as PartialApplyDefaultError).view.id).toBe(CREATED_ID);

    let caughtApply: unknown;
    await act(async () => {
      try {
        await result.current.applyDefaultsForAll({
          applyDefaultFilter: true,
          applyVisibleFields: false,
          newCompanyViewName: 'Черновик',
        });
      } catch (err) {
        caughtApply = err;
      }
    });
    expect(caughtApply).toBeInstanceOf(PartialApplyDefaultError);
    expect((caughtApply as PartialApplyDefaultError).view.id).toBe(CREATED_ID);
  });

  it('при смене viewKey синхронно сбрасывает фильтры в дефолт нового скоупа до ответа сервера (#1925)', async () => {
    const typeId = 'fffacc48-11db-441c-b465-2d9ce37effef';
    const resetExt = vi.fn();
    let resolveNextWs: ((v: FilterWorkspaceResponse) => void) | null = null;
    const baseWs = (vk: string): FilterWorkspaceResponse => ({
      viewKey: vk,
      entity: 'task',
      views: [],
      effectivePin: { kind: 'builtin', builtinId: 'recent_14d' },
      effectiveVisibleFields: ['status'],
      companyDefaultsMeta: {
        defaultsEpoch: 1,
        fieldsEpoch: 1,
        defaultPin: null,
        visibleFields: null,
        updatedAt: null,
      },
      canManageCompanyDefaults: false,
    });
    mocks.api.mockImplementation((path: string) => {
      if (path.includes(`viewKey=tasks.list.type.${typeId}`)) {
        return new Promise<FilterWorkspaceResponse>((res) => {
          resolveNextWs = res;
        });
      }
      return Promise.resolve(baseWs('tasks.list'));
    });

    const { result, rerender } = renderHook(
      ({ viewKey }: { viewKey: string }) =>
        useFilterWorkspace({
          viewKey,
          entity: 'task',
          defs: [{ id: 'status', label: 'Статус', type: 'select', options: [], match: () => true }],
          extBridge: {
            applyViewExt: vi.fn(),
            resetExt,
            getExtSnapshot: () => ({ sort: [], totals: [], columns: [] }),
          },
        }),
      { initialProps: { viewKey: 'tasks.list' }, wrapper: makeWrapper() },
    );
    await waitFor(() => expect(result.current.isLoadingWorkspace).toBe(false));

    // Выставляем ручной фильтр на общем журнале `tasks.list`.
    act(() => {
      result.current.setFilter('status', 'open');
    });
    expect(result.current.filters.status).toBe('open');

    // Переключаем viewKey на per-type: ещё ДО ответа сервера старый status сброшен,
    // а activeBuiltinId синхронно установлен в системный `recent_14d` (нет пустого `{}` запроса).
    rerender({ viewKey: `tasks.list.type.${typeId}` });
    expect(result.current.filters.status).toBeUndefined();
    expect(result.current.activeBuiltinId).toBe('recent_14d');
    expect(resetExt).toHaveBeenCalled();

    // Разрешаем висящий запрос, чтобы не оставлять незавершённых промисов.
    await act(async () => {
      resolveNextWs?.(baseWs(`tasks.list.type.${typeId}`));
    });
  });
});
