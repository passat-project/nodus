// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { filtersStrings, ui, type FilterGroup, type SavedView } from '@nodus/contracts';
import { TooltipProvider } from '@nodus/ui/components/tooltip';

import type { FilterFieldDef } from './list-filters.js';
import { MobileFilterSheet } from './mobile-filter-panel.js';
import type { FilterWorkspaceState } from './use-filter-workspace.js';
import type { ListToolbarState } from './use-list-toolbar.js';

const COMPLEX_TREE: FilterGroup = {
  kind: 'group',
  logic: 'or',
  items: [{ kind: 'rule', field: 'title', op: 'contains', value: 'А' }],
};

const COMPANY_VIEW: SavedView = {
  id: '00000000-0000-4000-8000-000000000101',
  name: 'Сложный вид',
  entity: 'task',
  scope: { kind: 'journal', viewKey: 'tasks.list' },
  level: 'company',
  filter: [],
  filterTree: COMPLEX_TREE,
  includeColumns: false,
  sort: [],
  totals: [],
  columns: [],
  createdAt: '2026-12-01T00:00:00.000Z',
  createdBy: null,
};

const DEFS: FilterFieldDef<unknown>[] = [
  { id: 'title', label: 'Название', type: 'text', match: () => true },
];

/** Панель инструментов мобильной шторки по умолчанию (пустой фильтр). */
function makeSheetToolbar(overrides: Partial<ListToolbarState> = {}): ListToolbarState {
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
    ...overrides,
  };
}

/** Рабочее пространство с активным сложным деревом (для сценариев #1746). */
function makeHidableWorkspace(overrides: Partial<FilterWorkspaceState> = {}): FilterWorkspaceState {
  return {
    ...makeSheetToolbar(),
    viewKey: 'tasks.list',
    entity: 'task',
    views: [COMPANY_VIEW],
    effectivePin: null,
    activeViewId: COMPANY_VIEW.id,
    activeBuiltinId: null,
    advancedTree: COMPLEX_TREE,
    hasComplexTree: true,
    serverFilter: {
      filterTree: COMPLEX_TREE,
      fullTree: COMPLEX_TREE,
      viewId: COMPANY_VIEW.id,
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
    saveFilter: vi.fn(),
    updateFilter: vi.fn(),
    deleteFilter: vi.fn(),
    applyDefaultsForAll: vi.fn(),
    canManageCompanyDefaults: true,
    canCreateCompanyFilter: true,
    advancedEnabled: true,
    isLoadingWorkspace: false,
    ...overrides,
  };
}

describe('MobileFilterSheet — сложное дерево И/ИЛИ (#1744)', () => {
  afterEach(() => cleanup());

  it('при пустом filters и hasComplexTree сохраняет fullTree и передаёт undefined в «Применить для всех»', async () => {
    const p = filtersStrings.panel;
    const saveFilter = vi.fn(async () => COMPANY_VIEW);
    const onOpenApplyForAll = vi.fn();
    const workspace: FilterWorkspaceState = {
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
      views: [COMPANY_VIEW],
      effectivePin: null,
      activeViewId: COMPANY_VIEW.id,
      activeBuiltinId: null,
      advancedTree: COMPLEX_TREE,
      hasComplexTree: true,
      serverFilter: {
        filterTree: COMPLEX_TREE,
        fullTree: COMPLEX_TREE,
        viewId: COMPANY_VIEW.id,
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
      saveFilter,
      updateFilter: vi.fn(),
      deleteFilter: vi.fn(),
      applyDefaultsForAll: vi.fn(),
      canManageCompanyDefaults: true,
      canCreateCompanyFilter: true,
      advancedEnabled: true,
      isLoadingWorkspace: false,
    };
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <TooltipProvider>
          <MobileFilterSheet
            open
            onOpenChange={vi.fn()}
            toolbar={{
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
            }}
            defs={DEFS}
            builtinPresets={[]}
            workspace={workspace}
            onOpenApplyForAll={onOpenApplyForAll}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: p.saveFilter }));
    fireEvent.change(screen.getByPlaceholderText(p.saveFilterPlaceholder), {
      target: { value: 'Сложный' },
    });
    fireEvent.click(screen.getByRole('button', { name: filtersStrings.advanced.save }));
    await waitFor(() =>
      expect(saveFilter).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Сложный', treeOverride: COMPLEX_TREE }),
      ),
    );

    fireEvent.click(screen.getByRole('button', { name: p.applyForAllBtn }));
    expect(onOpenApplyForAll).toHaveBeenCalledWith(undefined);
  });

  it('скрытие пустого поля при активном сложном дереве не сбрасывает черновик (#1746)', () => {
    const p = filtersStrings.panel;
    const setFilters = vi.fn();
    const setVisibleFields = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <TooltipProvider>
          <MobileFilterSheet
            open
            onOpenChange={vi.fn()}
            toolbar={makeSheetToolbar({ setFilters })}
            defs={DEFS}
            builtinPresets={[]}
            workspace={makeHidableWorkspace({ setVisibleFields })}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );

    // Поле «Название» пустое (filters = {}) — скрываем его из шторки.
    fireEvent.click(screen.getByRole('button', { name: `${p.hideField}: Название` }));
    expect(setVisibleFields).toHaveBeenCalledWith([]);

    // Черновик не помечен изменённым: «Готово» не применяет пустой фильтр,
    // поэтому активное сложное дерево не теряется.
    fireEvent.click(screen.getByRole('button', { name: ui.mobile.sheet.filtersDone }));
    expect(setFilters).not.toHaveBeenCalled();
  });

  it('скрытие активного поля помечает черновик и «Готово» применяет очищенный фильтр (#1746)', () => {
    const p = filtersStrings.panel;
    const setFilters = vi.fn();
    const setVisibleFields = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <TooltipProvider>
          <MobileFilterSheet
            open
            onOpenChange={vi.fn()}
            toolbar={makeSheetToolbar({ filters: { title: 'А' }, setFilters })}
            defs={DEFS}
            builtinPresets={[]}
            workspace={makeHidableWorkspace({ setVisibleFields })}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );

    // Активное поле «Название» (filters = { title: 'А' }) — скрываем его.
    fireEvent.click(screen.getByRole('button', { name: `${p.hideField}: Название` }));
    expect(setVisibleFields).toHaveBeenCalledWith([]);

    // Черновик изменён (активное поле снято): «Готово» применяет фильтр без него.
    fireEvent.click(screen.getByRole('button', { name: ui.mobile.sheet.filtersDone }));
    expect(setFilters).toHaveBeenCalledWith({});
  });
});
