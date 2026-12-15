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

const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: toastMocks }));
vi.mock('../lib/use-mobile.js', () => ({ useIsMobile: () => true }));
vi.mock('../absences/absence-badge.js', () => ({
  AbsenceBadge: () => null,
  AbsenceStatusCompact: () => null,
}));
vi.mock('../api/users-list.js', () => ({
  useActiveUsersList: () => ({ data: { items: [] } }),
}));
vi.mock('../api/departments-list.js', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../api/departments-list.js')>();
  return { ...orig, useDepartmentTreeManagement: () => ({ data: [] }) };
});
vi.mock('../api/roles.js', () => ({ useRoles: () => ({ data: [] }) }));

import type { FilterFieldDef, FilterState } from './list-filters.js';
import { MobileFilterSheet } from './mobile-filter-panel.js';
import type { FilterWorkspaceState } from './use-filter-workspace.js';
import type { ListToolbarState } from './use-list-toolbar.js';

/** Набор тестовых полей фильтров для мобильной шторки рабочего пространства. */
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

/** Фикстура сохранённого фильтра компании и личного фильтра. */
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

/** Создаёт базовый мок `FilterWorkspaceState` для тестов мобильной шторки. */
function makeWorkspace(patch: Partial<FilterWorkspaceState> = {}): FilterWorkspaceState {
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
    views: [PERSONAL_VIEW, COMPANY_VIEW],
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
  };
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

/** Рендерит `MobileFilterSheet` в провайдере React Query. */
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
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('сохраняет новый фильтр с галочками «Запомнить колонки» и «Для всех сотрудников»', async () => {
    const p = filtersStrings.panel;
    const saveFilter = vi.fn(async () => COMPANY_VIEW);
    const applySavedView = vi.fn();
    const ws = makeWorkspace({ saveFilter, applySavedView });

    renderSheet({ workspace: ws });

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
      });
    });
    expect(applySavedView).toHaveBeenCalledWith(COMPANY_VIEW);
    expect(toastMocks.success).toHaveBeenCalledWith(listsStrings.panel.viewSaved);
  });

  it('обрабатывает ошибку сохранения и позволяет выбрать recent_14d и сохранённые фильтры', async () => {
    const p = filtersStrings.panel;
    const saveFilter = vi.fn(async () => {
      throw new Error('fail');
    });
    const applyBuiltin = vi.fn();
    const applySavedView = vi.fn();
    const onOpenChange = vi.fn();
    const ws = makeWorkspace({ saveFilter, applyBuiltin, applySavedView });

    renderSheet({ workspace: ws, onOpenChange });

    // Проверка тоста при ошибке сохранения и отмены формы
    fireEvent.click(screen.getByRole('button', { name: p.saveFilter }));
    fireEvent.change(screen.getByPlaceholderText(p.saveFilterPlaceholder), {
      target: { value: 'Сломанный' },
    });
    fireEvent.click(screen.getByRole('button', { name: filtersStrings.advanced.save }));
    await waitFor(() => {
      expect(toastMocks.error).toHaveBeenCalledWith(listsStrings.panel.saveViewError);
    });
    fireEvent.click(screen.getByRole('button', { name: ui.common.cancel }));

    // Выбор встроенного среза recent_14d + нажатие «Готово»
    fireEvent.click(screen.getByRole('button', { name: p.builtinRecent14d }));
    fireEvent.click(screen.getByRole('button', { name: ui.mobile.sheet.filtersDone }));
    expect(applyBuiltin).toHaveBeenCalledWith(BUILTIN_TASK_RECENT_14D_ID);
    expect(onOpenChange).toHaveBeenCalledWith(false);

    // Выбор сохранённого фильтра компании и личного фильтра
    fireEvent.click(screen.getByRole('button', { name: COMPANY_VIEW.name }));
    expect(applySavedView).toHaveBeenCalledWith(COMPANY_VIEW);
    fireEvent.click(screen.getByRole('button', { name: PERSONAL_VIEW.name }));
    expect(applySavedView).toHaveBeenCalledWith(PERSONAL_VIEW);
  });

  it('показывает баннер сложных условий, кнопку «Применить для всех», сброс и применение', () => {
    const p = filtersStrings.panel;
    const resetAll = vi.fn();
    const onOpenApplyForAll = vi.fn();
    const onOpenChange = vi.fn();
    const ws = makeWorkspace({ hasComplexTree: true, resetAll });

    const { rerender } = renderSheet({
      workspace: ws,
      toolbar: makeToolbar({ title: 'тест' }),
      onOpenChange,
      onOpenApplyForAll,
    });

    // Баннер сложных условий
    expect(screen.getByText(p.complexActiveBanner)).toBeTruthy();

    // Кнопка «Применить для всех» закрывает шторку и вызывает колбэк
    fireEvent.click(screen.getByRole('button', { name: p.applyForAllBtn }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onOpenApplyForAll).toHaveBeenCalledTimes(1);

    // Сброс и применение через футер («Сбросить» → «Готово» → workspace.resetAll)
    fireEvent.click(screen.getByRole('button', { name: ui.filters.reset }));
    fireEvent.click(screen.getByRole('button', { name: ui.mobile.sheet.filtersDone }));
    expect(resetAll).toHaveBeenCalledTimes(1);

    // Открытие расширенного фильтра по кнопке «Настроить» в баннере
    fireEvent.click(screen.getByRole('button', { name: p.openAdvanced }));
    expect(screen.getByRole('heading', { name: filtersStrings.advanced.title })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });

    // Обычное применение фильтров без сброса и пресета вызывает applied.setFilters
    const applyToolbar = makeToolbar({ title: 'черновик' });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    rerender(
      <QueryClientProvider client={qc}>
        <MobileFilterSheet
          open
          onOpenChange={onOpenChange}
          toolbar={applyToolbar}
          defs={DEFS}
          builtinPresets={[]}
          workspace={makeWorkspace()}
        />
      </QueryClientProvider>,
    );
    fireEvent.change(screen.getByLabelText('Название'), { target: { value: 'новое' } });
    fireEvent.click(screen.getByRole('button', { name: ui.mobile.sheet.filtersDone }));
    expect(applyToolbar.setFilters).toHaveBeenCalledWith({
      title: { __cond: true, op: 'contains', value: 'новое' },
    });
  });
});
