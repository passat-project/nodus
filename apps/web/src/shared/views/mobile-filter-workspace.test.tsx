// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BUILTIN_TASK_RECENT_14D_ID,
  filtersStrings,
  listsStrings,
  ui,
  type SavedView,
} from '@nodus/contracts';

const toastMocks = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast: toastMocks }));
vi.mock('../lib/use-mobile.js', () => ({ useIsMobile: () => true }));
vi.mock('../absences/absence-badge.js', () => ({
  AbsenceBadge: () => null,
  AbsenceStatusCompact: () => null,
}));
vi.mock('../api/users-list.js', () => ({ useActiveUsersList: () => ({ data: { items: [] } }) }));
vi.mock('../api/departments-list.js', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../api/departments-list.js')>();
  return { ...orig, useDepartmentTreeManagement: () => ({ data: [] }) };
});
vi.mock('../api/roles.js', () => ({ useRoles: () => ({ data: [] }) }));

import type { FilterFieldDef, FilterState } from './list-filters.js';
import { MobileFilterSheet } from './mobile-filter-panel.js';
import type { FilterWorkspaceState } from './use-filter-workspace.js';
import type { ListToolbarState } from './use-list-toolbar.js';

const DEFS: FilterFieldDef<unknown>[] = [
  {
    id: 'stage',
    label: 'Стадия',
    type: 'select',
    options: [{ value: 'in_progress', label: 'В работе' }],
    match: () => true,
  },
  { id: 'title', label: 'Название', type: 'text', match: () => true },
];

const COMPANY_VIEW: SavedView = {
  id: '00000000-0000-0000-0000-000000000010',
  name: 'Срочные задачи',
  entity: 'task',
  scope: { kind: 'journal', viewKey: 'tasks.list' },
  level: 'company',
  filter: [],
  includeColumns: true,
  sort: [],
  totals: [],
  columns: [{ field: 'title' }],
  createdAt: '2026-12-01T00:00:00.000Z',
  createdBy: null,
};

const PERSONAL_VIEW: SavedView = {
  ...COMPANY_VIEW,
  id: '00000000-0000-0000-0000-000000000011',
  name: 'Мой список',
  level: 'personal',
  includeColumns: false,
};

const PROJECT_VIEW: SavedView = {
  ...COMPANY_VIEW,
  id: '00000000-0000-0000-0000-000000000012',
  name: 'Фильтр проекта',
  level: 'project',
  includeColumns: false,
};

/** Создаёт базовый мок `FilterWorkspaceState` для тестов мобильной шторки. */
function makeWorkspace(
  patch: Partial<FilterWorkspaceState> & { canCreateCompanyFilter?: boolean } = {},
): FilterWorkspaceState {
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
    views: [PERSONAL_VIEW, COMPANY_VIEW, PROJECT_VIEW],
    effectivePin: { kind: 'view', viewId: COMPANY_VIEW.id },
    activeViewId: null,
    activeBuiltinId: null,
    advancedTree: null,
    hasComplexTree: false,
    serverFilter: {
      fullTree: null,
      filterTree: null,
      viewId: undefined,
      closedSliceDays: null,
      exceedsUrlLimit: false,
    },
    visibleFieldIds: ['stage', 'title'],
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
  } as FilterWorkspaceState;
}

/** Создаёт мок `ListToolbarState` для `MobileFilterSheet`. */
function makeToolbar(filters: FilterState = {}): ListToolbarState {
  return {
    query: '',
    setQuery: vi.fn(),
    filters,
    setFilter: vi.fn(),
    setFilters: vi.fn(),
    resetAll: vi.fn(),
    presets: [],
    pinnedId: undefined,
    savePreset: vi.fn(),
    deletePreset: vi.fn(),
    togglePin: vi.fn(),
  };
}

function renderSheet(props: {
  workspace: FilterWorkspaceState;
  toolbar?: ListToolbarState;
  onOpenChange?: (open: boolean) => void;
  onOpenApplyForAll?: () => void;
}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MobileFilterSheet
        open
        onOpenChange={props.onOpenChange ?? vi.fn()}
        toolbar={props.toolbar ?? makeToolbar()}
        defs={DEFS}
        builtinPresets={[{ id: 'p-work', name: 'В работе', state: { stage: 'in_progress' } }]}
        workspace={props.workspace}
        onOpenApplyForAll={props.onOpenApplyForAll}
      />
    </QueryClientProvider>,
  );
}

describe('MobileFilterSheet + MobileFilterWorkspacePresets (#1319)', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('сохраняет черновик фильтра (treeOverride: draftTree) с галочками и скрывает «Для всех» при запрете', async () => {
    const p = filtersStrings.panel;
    const saveFilter = vi.fn(async () => COMPANY_VIEW);
    const applySavedView = vi.fn();
    renderSheet({
      workspace: makeWorkspace({ saveFilter, applySavedView }),
      toolbar: makeToolbar({ title: 'черновик' }),
    });

    fireEvent.click(screen.getByRole('button', { name: p.saveFilter }));
    fireEvent.change(screen.getByPlaceholderText(p.saveFilterPlaceholder), {
      target: { value: '  Новый общий  ' },
    });
    fireEvent.click(screen.getByLabelText(p.includeColumnsLabel));
    fireEvent.click(screen.getByLabelText(p.forAllEmployeesLabel));
    fireEvent.click(screen.getByRole('button', { name: filtersStrings.advanced.save }));

    await waitFor(() => {
      expect(saveFilter).toHaveBeenCalledWith({
        name: 'Новый общий',
        includeColumns: true,
        forAll: true,
        treeOverride: {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'title', op: 'contains', value: 'черновик' }],
        },
      });
    });
    expect(applySavedView).toHaveBeenCalledWith(COMPANY_VIEW);
    expect(toastMocks.success).toHaveBeenCalledWith(listsStrings.panel.viewSaved);
    cleanup();

    // При canCreateCompanyFilter: false чекбокс «Для всех» скрыт.
    renderSheet({ workspace: makeWorkspace({ canCreateCompanyFilter: false }) });
    fireEvent.click(screen.getByRole('button', { name: p.saveFilter }));
    expect(screen.queryByLabelText(p.forAllEmployeesLabel)).toBeNull();
  });

  it('показывает project/company/personal виды, recent_14d и обрабатывает ошибку сохранения', async () => {
    const p = filtersStrings.panel;
    const saveFilter = vi.fn(async () => {
      throw new Error('fail');
    });
    const applyBuiltin = vi.fn();
    const applySavedView = vi.fn();
    const onOpenChange = vi.fn();
    renderSheet({
      workspace: makeWorkspace({ saveFilter, applyBuiltin, applySavedView }),
      onOpenChange,
    });

    fireEvent.click(screen.getByRole('button', { name: p.saveFilter }));
    fireEvent.change(screen.getByPlaceholderText(p.saveFilterPlaceholder), {
      target: { value: 'Сломанный' },
    });
    fireEvent.click(screen.getByRole('button', { name: filtersStrings.advanced.save }));
    await waitFor(() =>
      expect(toastMocks.error).toHaveBeenCalledWith(listsStrings.panel.saveViewError),
    );
    fireEvent.click(screen.getByRole('button', { name: ui.common.cancel }));

    fireEvent.click(screen.getByRole('button', { name: p.builtinRecent14d }));
    fireEvent.click(screen.getByRole('button', { name: ui.mobile.sheet.filtersDone }));
    expect(applyBuiltin).toHaveBeenCalledWith(BUILTIN_TASK_RECENT_14D_ID);

    fireEvent.click(screen.getByRole('button', { name: COMPANY_VIEW.name }));
    expect(applySavedView).toHaveBeenCalledWith(COMPANY_VIEW);
    fireEvent.click(screen.getByRole('button', { name: PROJECT_VIEW.name }));
    expect(applySavedView).toHaveBeenCalledWith(PROJECT_VIEW);
    fireEvent.click(screen.getByRole('button', { name: PERSONAL_VIEW.name }));
    expect(applySavedView).toHaveBeenCalledWith(PERSONAL_VIEW);
  });

  it('открывает расширенный фильтр с черновиком filters, баннером сложных условий и сбросом', async () => {
    const p = filtersStrings.panel;
    const resetAll = vi.fn();
    const onOpenApplyForAll = vi.fn();
    const onOpenChange = vi.fn();
    const applyAdvancedTree = vi.fn();
    renderSheet({
      workspace: makeWorkspace({ hasComplexTree: true, resetAll, applyAdvancedTree }),
      toolbar: makeToolbar({ title: 'тест' }),
      onOpenChange,
      onOpenApplyForAll,
    });

    expect(screen.getByText(p.complexActiveBanner)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: p.applyForAllBtn }));
    expect(onOpenApplyForAll).toHaveBeenCalledWith({
      editingViewId: null,
      editingBuiltin: null,
      name: '',
      includeColumns: false,
      tree: {
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'title', op: 'contains', value: 'тест' }],
      },
    });

    // Открытие расширенного фильтра подхватывает локальный черновик (`тест`).
    fireEvent.click(screen.getByRole('button', { name: p.openAdvanced }));
    await waitFor(() => expect(screen.getAllByDisplayValue('тест')).toHaveLength(2));
    fireEvent.click(screen.getByRole('button', { name: filtersStrings.advanced.apply }));
    expect(applyAdvancedTree).toHaveBeenCalledWith({
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: 'title', op: 'contains', value: 'тест' }],
    });

    fireEvent.click(screen.getByRole('button', { name: ui.filters.reset }));
    fireEvent.click(screen.getByRole('button', { name: ui.mobile.sheet.filtersDone }));
    expect(resetAll).toHaveBeenCalledTimes(1);
  });

  it('не сбрасывает активный SavedView/hasComplexTree/builtin по «Готово» без правок черновика', () => {
    const toolbar = makeToolbar();
    const onOpenChange = vi.fn();
    const applyBuiltin = vi.fn();
    renderSheet({
      workspace: makeWorkspace({
        activeViewId: COMPANY_VIEW.id,
        activeBuiltinId: BUILTIN_TASK_RECENT_14D_ID,
        hasComplexTree: true,
        applyBuiltin,
      }),
      toolbar,
      onOpenChange,
    });
    fireEvent.click(screen.getByRole('button', { name: ui.mobile.sheet.filtersDone }));
    expect(toolbar.setFilters).not.toHaveBeenCalled();
    expect(applyBuiltin).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
