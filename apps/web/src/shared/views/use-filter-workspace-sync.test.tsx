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
import { filterWorkspaceStorageKey } from './list-filters-storage.js';
import { useFilterWorkspace } from './use-filter-workspace.js';

const DEFS: FilterFieldDef<unknown>[] = [
  { id: 'title', label: 'Название', type: 'text', match: () => true },
];

const VIEW_A: SavedView = {
  id: '00000000-0000-4000-8000-000000000201',
  name: 'Вид А',
  entity: 'task',
  scope: { kind: 'journal', viewKey: 'tasks.list' },
  level: 'personal',
  filter: [],
  filterTree: {
    kind: 'group',
    logic: 'and',
    items: [{ kind: 'rule', field: 'title', op: 'eq', value: 'Альфа' }],
  },
  includeColumns: false,
  sort: [],
  totals: [],
  columns: [],
  createdAt: '2026-12-01T00:00:00.000Z',
  createdBy: null,
};

const VIEW_B: SavedView = {
  ...VIEW_A,
  id: '00000000-0000-4000-8000-000000000202',
  name: 'Вид Б',
  filterTree: {
    kind: 'group',
    logic: 'and',
    items: [{ kind: 'rule', field: 'title', op: 'eq', value: 'Бета' }],
  },
};

/** Формирует ответ `GET /views/workspace`. */
function makeWs(patch: Partial<FilterWorkspaceResponse> = {}): FilterWorkspaceResponse {
  return {
    viewKey: 'tasks.list',
    entity: 'task',
    views: [VIEW_A, VIEW_B],
    effectivePin: null,
    effectiveVisibleFields: ['title'],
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

/** Создаёт обёртку `QueryClientProvider` для тестов синхронизации. */
function makeWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return { qc, Wrapper };
}

describe('useFilterWorkspace sync без F5 (#1319)', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('(а) сбрасывает activeViewId при удалении активного SavedView на сервере, не трогая свежесозданный', async () => {
    let ws = makeWs();
    mocks.api.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path.startsWith('/views/workspace')) return ws;
      if (path === '/views' && init?.method === 'POST') return { ...VIEW_A, id: 'fresh-id' };
      return {};
    });

    const { qc, Wrapper } = makeWrapper();
    const { result } = renderHook(
      () => useFilterWorkspace({ viewKey: 'tasks.list', entity: 'task', defs: DEFS }),
      { wrapper: Wrapper },
    );
    await waitFor(() => expect(result.current.views).toHaveLength(2));

    // Применяем VIEW_A (выставляется appliedViewSigRef), затем удаляем его из ответа сервера.
    act(() => result.current.applySavedView(VIEW_A));
    expect(result.current.activeViewId).toBe(VIEW_A.id);
    expect(result.current.filters.title).toBe('Альфа');

    ws = makeWs({ views: [VIEW_B] });
    await act(async () => qc.invalidateQueries({ queryKey: ['views'] }));
    await waitFor(() => expect(result.current.activeViewId).toBeNull());
    expect(result.current.filters).toEqual({});

    // Свежесозданный вид (при ранее активном или пустом appliedViewSigRef) подхватывает подпись
    // при появлении в views и реагирует на последующее удаление на сервере без F5.
    act(() => result.current.applySavedView(VIEW_B));
    await act(async () => {
      await result.current.saveFilter({ name: 'Свежий' });
    });
    expect(result.current.activeViewId).toBe('fresh-id');
    ws = makeWs({ views: [VIEW_B, { ...VIEW_A, id: 'fresh-id' }] });
    await act(async () => qc.invalidateQueries({ queryKey: ['views'] }));
    await waitFor(() => expect(result.current.views).toHaveLength(2));
    expect(result.current.activeViewId).toBe('fresh-id');
    ws = makeWs({ views: [VIEW_B] });
    await act(async () => qc.invalidateQueries({ queryKey: ['views'] }));
    await waitFor(() => expect(result.current.activeViewId).toBeNull());
  });

  it('(б) сбрасывает оптимистичный recent_14d при effectivePin: null и defaultsEpoch: 1 на чистом браузере', async () => {
    mocks.api.mockResolvedValue(makeWs({ effectivePin: null }));
    const { Wrapper } = makeWrapper();

    const { result } = renderHook(
      () => useFilterWorkspace({ viewKey: 'tasks.list', entity: 'task', defs: DEFS }),
      { wrapper: Wrapper },
    );
    // На первом кадре до ответа сервера оптимистично активен recent_14d.
    expect(result.current.activeBuiltinId).toBe(BUILTIN_TASK_RECENT_14D_ID);
    expect(result.current.filters.closedSlice).toBe('14');

    // После ответа сервера с effectivePin: null оптимистичный срез сбрасывается.
    await waitFor(() => expect(result.current.activeBuiltinId).toBeNull());
    expect(result.current.filters).toEqual({});
  });

  it('(в) при cachedInitial (dataUpdatedAt: 0) подхватывает новый личный effectivePin из живого ответа', async () => {
    const cached = makeWs({
      effectivePin: { kind: 'view', viewId: VIEW_A.id },
    });
    localStorage.setItem(filterWorkspaceStorageKey(null, 'tasks.list'), JSON.stringify(cached));

    let resolveLive: (v: FilterWorkspaceResponse) => void = () => {};
    mocks.api.mockImplementation(
      () =>
        new Promise<FilterWorkspaceResponse>((resolve) => {
          resolveLive = resolve;
        }),
    );

    const { Wrapper } = makeWrapper();
    const { result } = renderHook(
      () => useFilterWorkspace({ viewKey: 'tasks.list', entity: 'task', defs: DEFS }),
      { wrapper: Wrapper },
    );
    // Пока идёт запрос, активен кэшированный VIEW_A.
    expect(result.current.activeViewId).toBe(VIEW_A.id);
    expect(result.current.filters.title).toBe('Альфа');

    // Живой ответ с тем же defaultsEpoch: 1, но новым личным effectivePin -> VIEW_B применяется без F5.
    await act(async () => {
      resolveLive(makeWs({ effectivePin: { kind: 'view', viewId: VIEW_B.id } }));
    });
    await waitFor(() => expect(result.current.activeViewId).toBe(VIEW_B.id));
    expect(result.current.filters.title).toBe('Бета');
  });

  it('(г) при восстановлении activeViewId из URL (initialState) применяет колонки/ext вида на первом живом ответе (#1970)', async () => {
    const viewWithColumns: SavedView = {
      ...VIEW_A,
      includeColumns: true,
      columns: [{ field: 'title' }, { field: 'assignee' }],
      sort: [{ field: 'title', dir: 'asc' }],
    };
    mocks.api.mockResolvedValue(makeWs({ views: [viewWithColumns, VIEW_B] }));

    const columnsBridge = {
      snapshotColumns: () => ['title'],
      applyColumns: vi.fn(),
    };
    const extBridge = {
      getExtSnapshot: () => ({ sort: [], totals: [], columns: [] }),
      applyViewExt: vi.fn(),
      resetExt: vi.fn(),
    };

    const { Wrapper } = makeWrapper();
    const { result } = renderHook(
      () =>
        useFilterWorkspace({
          viewKey: 'tasks.list',
          entity: 'task',
          defs: DEFS,
          columnsBridge,
          extBridge,
          initialState: {
            hasFilterOverride: true,
            activeViewId: viewWithColumns.id,
            filters: { title: 'Альфа' },
          },
        }),
      { wrapper: Wrapper },
    );

    await waitFor(() =>
      expect(columnsBridge.applyColumns).toHaveBeenCalledWith(['title', 'assignee']),
    );
    expect(extBridge.applyViewExt).toHaveBeenCalledWith(viewWithColumns);
    expect(result.current.activeViewId).toBe(viewWithColumns.id);
    expect(result.current.filters.title).toBe('Альфа');
  });

  it('(д) при переносе activeViewId чужого viewKey (Список → Канбан) снимает activeViewId и сохраняет фильтры (#1970)', async () => {
    // На новом представлении (напр. tasks.kanban) вида VIEW_A нет в workspace.views.
    mocks.api.mockResolvedValue(makeWs({ viewKey: 'tasks.kanban', views: [VIEW_B] }));

    const { Wrapper } = makeWrapper();
    const { result } = renderHook(
      () =>
        useFilterWorkspace({
          viewKey: 'tasks.kanban',
          entity: 'task',
          defs: DEFS,
          initialState: {
            hasFilterOverride: true,
            activeViewId: VIEW_A.id,
            filters: { title: 'Альфа' },
          },
        }),
      { wrapper: Wrapper },
    );

    await waitFor(() => expect(result.current.activeViewId).toBeNull());
    expect(result.current.filters.title).toBe('Альфа');
  });
});
