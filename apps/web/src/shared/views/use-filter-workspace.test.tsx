// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BUILTIN_TASK_RECENT_14D_ID,
  type FilterWorkspaceResponse,
  type SavedView,
} from '@nodus/contracts';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api-client.js', () => ({ api: mocks.api }));

import type { FilterFieldDef } from './list-filters.js';
import { useFilterWorkspace, type FilterExtBridge } from './use-filter-workspace.js';
import { useViewStore } from './view-store.js';
import { createViewStoreColumnsBridge } from './view-store-columns-bridge.js';

/** Описания тестовых полей и колонок таблицы. */
const DEFS: FilterFieldDef<unknown>[] = [
  { id: 'title', label: 'Название', type: 'text', match: () => true },
  { id: 'stage', label: 'Стадия', type: 'select', options: [], match: () => true },
  { id: 'deadline', label: 'Срок', type: 'dateRange', match: () => true },
];
const COLUMNS = [
  { id: 'title', defaultVisible: true },
  { id: 'stage', defaultVisible: true },
  { id: 'deadline', defaultVisible: false },
];

/** Фикстуры сохранённых представлений (с закреплёнными колонками и сложным деревом). */
const VIEW_COLS: SavedView = {
  id: '00000000-0000-0000-0000-000000000101',
  name: 'С колонками',
  entity: 'task',
  scope: { kind: 'journal', viewKey: 'tasks.list' },
  level: 'company',
  filter: [],
  filterTree: {
    kind: 'group',
    logic: 'or',
    items: [
      { kind: 'rule', field: 'title', op: 'contains', value: 'А' },
      { kind: 'rule', field: 'title', op: 'contains', value: 'Б' },
    ],
  },
  includeColumns: true,
  sort: [],
  totals: [],
  columns: [{ field: 'deadline' }, { field: 'title' }],
  createdAt: '2026-12-01T00:00:00.000Z',
  createdBy: null,
};

const PERSONAL_VIEW: SavedView = {
  ...VIEW_COLS,
  id: '00000000-0000-0000-0000-000000000102',
  name: 'Мой фильтр',
  level: 'personal',
  includeColumns: false,
  filterTree: undefined,
};

/** Формирует ответ `GET /views/workspace`. */
function makeWorkspaceResponse(
  patch: Partial<FilterWorkspaceResponse> = {},
): FilterWorkspaceResponse {
  return {
    viewKey: 'tasks.list',
    entity: 'task',
    views: [VIEW_COLS, PERSONAL_VIEW],
    effectivePin: null,
    effectiveVisibleFields: ['title', 'stage'],
    companyDefaultsMeta: {
      defaultsEpoch: 1,
      fieldsEpoch: 1,
      defaultPin: null,
      visibleFields: null,
      updatedAt: null,
    },
    canManageCompanyDefaults: true,
    ...patch,
  };
}

/** Создаёт обёртку `QueryClientProvider` для `renderHook`. */
function makeWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
}

describe('useFilterWorkspace и createViewStoreColumnsBridge (#1319)', () => {
  beforeEach(() => {
    localStorage.clear();
    useViewStore.setState({ views: {}, sorts: {} });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('снимает снапшот и откатывает колонки через columnsBridge при applySavedView / applyBuiltin / resetAll', async () => {
    const wsData = makeWorkspaceResponse();
    mocks.api.mockImplementation(async (path: string) => {
      if (path.startsWith('/views/workspace')) return wsData;
      return {};
    });

    // Проверяем createViewStoreColumnsBridge: снапшот и применение к чистому store
    const storeBridge = createViewStoreColumnsBridge('tasks.list', 'task', COLUMNS);
    expect(storeBridge.snapshotColumns()).toEqual(['title', 'stage']);
    storeBridge.applyColumns(['deadline', 'title']);
    expect(storeBridge.snapshotColumns()).toEqual(['deadline', 'title']);

    // Проверяем цикл снапшота и отката в useFilterWorkspace
    const applyColumns = vi.fn();
    const columnsBridge = {
      snapshotColumns: vi.fn(() => ['title', 'stage']),
      applyColumns,
    };
    const extBridge: FilterExtBridge = {
      applyViewExt: vi.fn(),
      resetExt: vi.fn(),
      getExtSnapshot: () => ({ sort: [], totals: [], columns: [] }),
    };

    const { result } = renderHook(
      () =>
        useFilterWorkspace({
          viewKey: 'tasks.list',
          entity: 'task',
          defs: DEFS,
          builtinPresets: [{ id: 'p-open', name: 'Открытые', state: { stage: 'open' } }],
          columnsBridge,
          extBridge,
        }),
      { wrapper: makeWrapper() },
    );

    await waitFor(() => expect(result.current.views).toHaveLength(2));

    // Применение вида с includeColumns=true снимает снапшот и подменяет колонки
    act(() => result.current.applySavedView(VIEW_COLS));
    expect(result.current.hasComplexTree).toBe(true);
    expect(columnsBridge.snapshotColumns).toHaveBeenCalledTimes(1);
    expect(applyColumns).toHaveBeenLastCalledWith(['deadline', 'title']);
    expect(extBridge.applyViewExt).toHaveBeenCalledWith(VIEW_COLS);

    // applyBuiltin откатывает колонки к снапшоту и устанавливает встроенный пресет
    act(() => result.current.applyBuiltin(BUILTIN_TASK_RECENT_14D_ID));
    expect(applyColumns).toHaveBeenLastCalledWith(['title', 'stage']);
    expect(result.current.filters.closedSlice).toBe('14');

    // applySavedView снова меняет колонки, resetAll откатывает их и сбрасывает extBridge
    act(() => result.current.applySavedView(VIEW_COLS));
    act(() => result.current.resetAll());
    expect(applyColumns).toHaveBeenLastCalledWith(['title', 'stage']);
    expect(extBridge.resetExt).toHaveBeenCalledTimes(1);
    expect(result.current.filters).toEqual({});
  });

  it('обрабатывает applyAdvancedTree, видимые поля, saveFilter, deleteFilter и applyDefaultsForAll', async () => {
    const CREATED_ID = '00000000-0000-0000-0000-000000000199';
    let wsData = makeWorkspaceResponse({
      effectivePin: { kind: 'view', viewId: PERSONAL_VIEW.id },
    });
    mocks.api.mockImplementation(
      async (path: string, init?: { method?: string; body?: unknown }) => {
        if (path.startsWith('/views/workspace')) return wsData;
        if (path === '/views' && init?.method === 'POST') {
          const created = { ...PERSONAL_VIEW, id: CREATED_ID };
          wsData = { ...wsData, views: [...wsData.views, created] };
          return created;
        }
        if (path.startsWith('/views/') && init?.method === 'PATCH') {
          const promoted = { ...PERSONAL_VIEW, id: CREATED_ID, level: 'company' as const };
          wsData = {
            ...wsData,
            views: wsData.views.map((v) => (v.id === CREATED_ID ? promoted : v)),
          };
          return promoted;
        }
        if (path.startsWith('/views/prefs/')) return wsData;
        if (path === '/views/company-defaults/apply') return wsData;
        return undefined;
      },
    );

    const { result } = renderHook(
      () => useFilterWorkspace({ viewKey: 'tasks.list', entity: 'task', defs: DEFS }),
      { wrapper: makeWrapper() },
    );
    await waitFor(() => expect(result.current.activeViewId).toBe(PERSONAL_VIEW.id));

    // Простое AND-дерево переходит в плоские filters
    act(() =>
      result.current.applyAdvancedTree({
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'title', op: 'eq', value: 'Смета' }],
      }),
    );
    expect(result.current.hasComplexTree).toBe(false);
    expect(result.current.filters.title).toBe('Смета');

    // Сложное OR-дерево выставляет hasComplexTree=true
    act(() => result.current.applyAdvancedTree(VIEW_COLS.filterTree!));
    expect(result.current.hasComplexTree).toBe(true);
    act(() => result.current.applyAdvancedTree(null));
    expect(result.current.hasComplexTree).toBe(false);

    // Видимые поля, сохранение, удаление и «Применить для всех»
    act(() => result.current.addVisibleField('deadline'));
    await waitFor(() =>
      expect(mocks.api).toHaveBeenCalledWith(
        '/views/prefs/tasks.list',
        expect.objectContaining({ method: 'PUT' }),
      ),
    );
    act(() => result.current.hideVisibleField('stage'));

    await act(async () => {
      const created = await result.current.saveFilter({ name: 'Новый', forAll: true });
      expect(created.id).toBe('00000000-0000-0000-0000-000000000199');
    });
    await act(async () => {
      await result.current.applyDefaultsForAll({
        applyDefaultFilter: true,
        applyVisibleFields: true,
        targetViewId: '00000000-0000-0000-0000-000000000199',
        promoteActivePersonalView: true,
      });
      await result.current.deleteFilter('00000000-0000-0000-0000-000000000199');
    });
    expect(result.current.activeViewId).toBeNull();
  });

  it('изолирует scopeKey по projectId, откатывает локальные колонки, реагирует на рост epoch и правку вида', async () => {
    const P1 = '00000000-0000-4000-8000-0000000000p1';
    let currentWs = makeWorkspaceResponse({
      effectivePin: { kind: 'view', viewId: PERSONAL_VIEW.id },
    });
    mocks.api.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path.startsWith('/views/workspace')) return currentWs;
      if (path === '/views' && init?.method === 'POST') return { ...PERSONAL_VIEW, id: 'v-new' };
      return {};
    });

    const bridge = createViewStoreColumnsBridge(
      'projects.list',
      'project',
      [
        { id: 'name', defaultVisible: true },
        { id: 'myRole', defaultVisible: true },
        { id: 'status', defaultVisible: true },
        { id: 'code', defaultVisible: false },
      ],
      { status: 'stage' },
    );
    expect(bridge.snapshotColumns()).toEqual(['name', 'stage']);
    expect(bridge.snapshotLocalColumns?.()).toEqual(['name', 'myRole', 'status']);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(
      () =>
        useFilterWorkspace({
          viewKey: 'tasks.list',
          entity: 'task',
          projectId: P1,
          defs: DEFS,
          columnsBridge: bridge,
        }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.activeViewId).toBe(PERSONAL_VIEW.id));
    expect(result.current.scopeKey).toBe(`tasks.list|${P1}`);
    expect(result.current.canCreateCompanyFilter).toBe(false);
    expect(
      localStorage.getItem(`nodus-filter-workspace-v2:anonymous:tasks.list|${P1}`),
    ).toBeTruthy();

    await act(async () => {
      await result.current.saveFilter({ name: 'Пр', forAll: true });
    });
    expect(mocks.api).toHaveBeenCalledWith(
      '/views',
      expect.objectContaining({ body: expect.objectContaining({ level: 'project' }) }),
    );

    act(() =>
      result.current.applySavedView({ ...VIEW_COLS, id: 'v-code', columns: [{ field: 'code' }] }),
    );
    expect(bridge.snapshotLocalColumns?.()).toEqual(['code']);
    act(() => result.current.resetAll());
    expect(bridge.snapshotLocalColumns?.()).toEqual(['name', 'myRole', 'status']);

    act(() => result.current.applySavedView(PERSONAL_VIEW));
    currentWs = makeWorkspaceResponse({
      views: [
        VIEW_COLS,
        {
          ...PERSONAL_VIEW,
          filterTree: {
            kind: 'group',
            logic: 'and',
            items: [{ kind: 'rule', field: 'title', op: 'eq', value: 'Обновлённый' }],
          },
        },
      ],
    });
    await act(async () => qc.invalidateQueries({ queryKey: ['views'] }));
    await waitFor(() => expect(result.current.filters.title).toBe('Обновлённый'));

    currentWs = makeWorkspaceResponse({
      effectivePin: null,
      companyDefaultsMeta: { ...currentWs.companyDefaultsMeta, defaultsEpoch: 2 },
    });
    await act(async () => qc.invalidateQueries({ queryKey: ['views'] }));
    await waitFor(() => expect(result.current.filters).toEqual({}));
    expect(result.current.activeViewId).toBeNull();
  });
});
