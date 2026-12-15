// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BUILTIN_TASK_RECENT_14D_ID,
  filtersStrings,
  listsStrings,
  type FilterWorkspaceResponse,
  type SavedView,
} from '@nodus/contracts';
import { TooltipProvider } from '@nodus/ui/components/tooltip';

const mocks = vi.hoisted(() => ({ api: vi.fn(), toastSuccess: vi.fn(), toastError: vi.fn() }));
vi.mock('../api-client.js', () => ({ api: mocks.api }));
vi.mock('sonner', () => ({ toast: { success: mocks.toastSuccess, error: mocks.toastError } }));

import type { FilterFieldDef } from './list-filters.js';
import {
  useFilterWorkspace,
  type FilterExtBridge,
  type FilterWorkspaceState,
} from './use-filter-workspace.js';
import { useViewStore } from './view-store.js';
import { createViewStoreColumnsBridge } from './view-store-columns-bridge.js';
import { WorkspaceFilterSidebar } from './workspace-filter-sidebar.js';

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

/** Создаёт мок состояния `FilterWorkspaceState` для тестирования `WorkspaceFilterSidebar`. */
function makeSidebarWorkspace(patch: Partial<FilterWorkspaceState> = {}): FilterWorkspaceState {
  return {
    query: '',
    setQuery: vi.fn(),
    filters: {},
    setFilter: vi.fn(),
    setFilters: vi.fn(),
    resetAll: vi.fn(),
    presets: [],
    pinnedId: undefined,
    savePreset: vi.fn(),
    deletePreset: vi.fn(),
    togglePin: vi.fn(),
    viewKey: 'tasks.list',
    entity: 'task',
    views: [VIEW_COLS, PERSONAL_VIEW],
    effectivePin: { kind: 'view', viewId: VIEW_COLS.id },
    activeViewId: VIEW_COLS.id,
    activeBuiltinId: null,
    advancedTree: null,
    hasComplexTree: false,
    serverFilter: {
      fullTree: null,
      filterTree: null,
      viewId: VIEW_COLS.id,
      closedSliceDays: null,
      exceedsUrlLimit: false,
    },
    visibleFieldIds: ['title'],
    addVisibleField: vi.fn(),
    hideVisibleField: vi.fn(),
    setVisibleFields: vi.fn(),
    applySavedView: vi.fn(),
    applyBuiltin: vi.fn(),
    applyAdvancedTree: vi.fn(),
    togglePinRef: vi.fn(),
    saveFilter: vi.fn(async () => PERSONAL_VIEW),
    updateFilter: vi.fn(),
    deleteFilter: vi.fn(),
    applyDefaultsForAll: vi.fn(),
    canManageCompanyDefaults: true,
    advancedEnabled: true,
    isLoadingWorkspace: false,
    ...patch,
  };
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
    const wsData = makeWorkspaceResponse({
      effectivePin: { kind: 'view', viewId: PERSONAL_VIEW.id },
    });
    mocks.api.mockImplementation(
      async (path: string, init?: { method?: string; body?: unknown }) => {
        if (path.startsWith('/views/workspace')) return wsData;
        if (path === '/views' && init?.method === 'POST')
          return { ...PERSONAL_VIEW, id: '00000000-0000-0000-0000-000000000199' };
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
      });
      await result.current.deleteFilter('00000000-0000-0000-0000-000000000199');
    });
    expect(result.current.activeViewId).toBeNull();
  });

  it('WorkspaceFilterSidebar рендерит группы, сохраняет и удаляет фильтры с уведомлениями', async () => {
    const p = filtersStrings.panel;
    const saveFilter = vi.fn(async () => PERSONAL_VIEW);
    const deleteFilter = vi.fn(async () => undefined).mockRejectedValueOnce(new Error('err'));
    const applyBuiltin = vi.fn();
    const applySavedView = vi.fn();

    render(
      <TooltipProvider>
        <WorkspaceFilterSidebar
          workspace={makeSidebarWorkspace({
            applySavedView,
            applyBuiltin,
            saveFilter,
            deleteFilter,
          })}
          builtinPresets={[]}
          onOpenAdvanced={vi.fn()}
        />
      </TooltipProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: p.builtinRecent14d }));
    expect(applyBuiltin).toHaveBeenCalledWith(BUILTIN_TASK_RECENT_14D_ID);

    fireEvent.click(screen.getByRole('button', { name: PERSONAL_VIEW.name }));
    expect(applySavedView).toHaveBeenCalledWith(PERSONAL_VIEW);

    // Ошибка и успех удаления
    const deleteBtns = screen.getAllByRole('button', {
      name: filtersStrings.advanced ? 'Удалить фильтр' : '',
    });
    fireEvent.click(deleteBtns[1]!);
    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(listsStrings.panel.saveViewError),
    );
    fireEvent.click(deleteBtns[1]!);
    await waitFor(() =>
      expect(mocks.toastSuccess).toHaveBeenCalledWith(listsStrings.panel.viewDeleted),
    );

    // Инлайн-сохранение по Enter
    fireEvent.click(screen.getByRole('button', { name: p.saveFilter }));
    const input = screen.getByPlaceholderText(p.saveFilterPlaceholder);
    fireEvent.change(input, { target: { value: 'Быстрый' } });
    fireEvent.click(screen.getByLabelText(p.includeColumnsLabel));
    fireEvent.click(screen.getByLabelText(p.forAllEmployeesLabel));
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() =>
      expect(saveFilter).toHaveBeenCalledWith({
        name: 'Быстрый',
        includeColumns: true,
        forAll: true,
      }),
    );
  });
});
