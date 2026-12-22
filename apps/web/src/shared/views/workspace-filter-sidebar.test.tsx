// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BUILTIN_TASK_RECENT_14D_ID,
  filtersStrings,
  listsStrings,
  type SavedView,
} from '@nodus/contracts';
import { TooltipProvider } from '@nodus/ui/components/tooltip';

const mocks = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('sonner', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

import type { FilterWorkspaceState } from './use-filter-workspace.js';
import { WorkspaceFilterSidebar } from './workspace-filter-sidebar.js';

const COMPANY_VIEW: SavedView = {
  id: '00000000-0000-4000-8000-000000000101',
  name: 'С колонками',
  entity: 'task',
  scope: { kind: 'journal', viewKey: 'tasks.list' },
  level: 'company',
  filter: [],
  includeColumns: true,
  sort: [],
  totals: [],
  columns: [{ field: 'deadline' }, { field: 'title' }],
  createdAt: '2026-12-01T00:00:00.000Z',
  createdBy: null,
};

const PERSONAL_VIEW: SavedView = {
  ...COMPANY_VIEW,
  id: '00000000-0000-4000-8000-000000000102',
  name: 'Мой фильтр',
  level: 'personal',
  includeColumns: false,
};

/** Создаёт мок `FilterWorkspaceState` для тестирования сайдбара панели фильтров. */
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
    views: [COMPANY_VIEW, PERSONAL_VIEW],
    effectivePin: { kind: 'view', viewId: COMPANY_VIEW.id },
    activeViewId: COMPANY_VIEW.id,
    activeBuiltinId: null,
    advancedTree: null,
    hasComplexTree: false,
    serverFilter: {
      fullTree: null,
      filterTree: null,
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

describe('WorkspaceFilterSidebar (#1319)', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('рендерит группы, сохраняет и удаляет фильтры с уведомлениями', async () => {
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

    const deleteBtns = screen.getAllByRole('button', { name: 'Удалить фильтр' });
    fireEvent.click(deleteBtns[1]!);
    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(listsStrings.panel.saveViewError),
    );
    fireEvent.click(deleteBtns[1]!);
    await waitFor(() =>
      expect(mocks.toastSuccess).toHaveBeenCalledWith(listsStrings.panel.viewDeleted),
    );

    fireEvent.click(screen.getByRole('button', { name: p.saveFilter }));
    const input = screen.getByPlaceholderText(p.saveFilterPlaceholder);
    fireEvent.change(input, { target: { value: 'Быстрый' } });
    fireEvent.click(screen.getByLabelText(p.includeColumnsLabel));
    fireEvent.click(screen.getByLabelText(p.forAllEmployeesLabel));
    fireEvent.click(screen.getByLabelText(p.setAsDefaultForAllLabel));
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() =>
      expect(saveFilter).toHaveBeenCalledWith({
        name: 'Быстрый',
        includeColumns: true,
        forAll: true,
        setAsDefault: true,
      }),
    );
  });
});
