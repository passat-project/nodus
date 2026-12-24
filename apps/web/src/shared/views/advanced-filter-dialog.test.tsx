// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BUILTIN_TASK_RECENT_14D_TREE,
  filtersStrings,
  listsStrings,
  type FilterGroup,
  type SavedView,
} from '@nodus/contracts';
import { TooltipProvider } from '@nodus/ui/components/tooltip';

import { AdvancedFilterDialog } from './advanced-filter-dialog.js';
import { CLOSED_SLICE_FIELD_ID } from './filter-tree-codec.js';
import type { FilterFieldDef } from './list-filters.js';
import type { FilterWorkspaceState } from './use-filter-workspace.js';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const DEFS: FilterFieldDef<unknown>[] = [
  { id: 'title', label: 'Название', type: 'text', match: () => true },
  {
    id: 'stage',
    label: 'Статус',
    type: 'select',
    options: [{ value: 'open', label: 'Открыта' }],
    match: () => true,
  },
  { id: CLOSED_SLICE_FIELD_ID, label: 'Завершённые', type: 'select', match: () => true },
  { id: 'scope', label: 'Охват', type: 'select', match: () => true },
];

function makeView(patch: Partial<SavedView> = {}): SavedView {
  return {
    id: '00000000-0000-4000-8000-0000000000v1',
    name: 'Мои открытые',
    entity: 'task',
    scope: { kind: 'journal' },
    level: 'personal',
    filter: [],
    filterTree: {
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: 'title', op: 'contains', value: 'проект' }],
    },
    includeColumns: false,
    sort: [],
    totals: [],
    columns: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    createdBy: null,
    ...patch,
  };
}

function makeWorkspace(
  patch: Partial<FilterWorkspaceState> & {
    canCreateCompanyFilter?: boolean;
    extSnapshot?: () => unknown;
  } = {},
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
    views: [],
    effectivePin: null,
    activeViewId: null,
    activeBuiltinId: null,
    advancedTree: null,
    hasComplexTree: false,
    serverFilter: {
      filterTree: null,
      fullTree: null,
      viewId: undefined,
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
    canManageCompanyDefaults: false,
    advancedEnabled: true,
    isLoadingWorkspace: false,
    ...patch,
  } as FilterWorkspaceState;
}

function dialogNode(
  workspace: FilterWorkspaceState,
  extra: Partial<Parameters<typeof AdvancedFilterDialog>[0]> = {},
) {
  return (
    <TooltipProvider>
      <AdvancedFilterDialog
        open
        onOpenChange={vi.fn()}
        workspace={workspace}
        defs={DEFS}
        {...extra}
      />
    </TooltipProvider>
  );
}

function renderDialog(
  workspace: FilterWorkspaceState,
  extra: Partial<Parameters<typeof AdvancedFilterDialog>[0]> = {},
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onOpenChange = extra.onOpenChange ?? vi.fn();
  const res = render(
    <QueryClientProvider client={client}>
      {dialogNode(workspace, { ...extra, onOpenChange })}
    </QueryClientProvider>,
  );
  return {
    onOpenChange,
    rerenderWith: (nextExtra: Partial<Parameters<typeof AdvancedFilterDialog>[0]>) =>
      res.rerender(
        <QueryClientProvider client={client}>
          {dialogNode(workspace, { ...extra, ...nextExtra, onOpenChange })}
        </QueryClientProvider>,
      ),
    ...res,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => undefined;
  Element.prototype.releasePointerCapture ??= () => undefined;
  Element.prototype.scrollIntoView ??= () => undefined;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

afterEach(() => cleanup());

describe('AdvancedFilterDialog (#1319)', () => {
  const adv = filtersStrings.advanced;
  const pnl = filtersStrings.panel;

  it('переключает И/ИЛИ, исключает excludeFieldIds и closedSlice, применяет дерево', async () => {
    const applyAdvancedTree = vi.fn();
    const { onOpenChange } = renderDialog(makeWorkspace({ applyAdvancedTree }), {
      excludeFieldIds: new Set(['scope']),
    });

    expect(screen.getByText(adv.emptyRulesHint)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: adv.logicOrShort }));
    fireEvent.click(screen.getByRole('button', { name: adv.addRule }));
    fireEvent.click(screen.getByRole('button', { name: adv.addGroup }));
    fireEvent.click(screen.getAllByRole('button', { name: adv.logicOrShort })[1]!);
    fireEvent.click(screen.getAllByRole('button', { name: adv.addRule })[0]!);
    expect(screen.getAllByLabelText(adv.removeRule).length).toBe(3);

    // Проверяем селект полей: `closedSlice` и `scope` исключены.
    const fieldSelect = screen.getAllByRole('combobox')[0]!;
    fireEvent.focus(fieldSelect);
    fireEvent.keyDown(fieldSelect, { key: 'Enter' });
    const listbox = await screen.findByRole('listbox');
    expect(within(listbox).queryByText('Завершённые')).toBeNull();
    expect(within(listbox).queryByText('Охват')).toBeNull();
    expect(within(listbox).getByText('Статус')).toBeDefined();

    fireEvent.click(screen.getAllByLabelText(adv.removeRule)[0]!);
    fireEvent.click(screen.getByLabelText(adv.removeGroup));
    expect(screen.queryAllByLabelText(adv.removeRule)).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: adv.addRule }));
    fireEvent.change(screen.getByPlaceholderText(adv.enterValue), {
      target: { value: 'Смета' },
    });
    fireEvent.click(screen.getByRole('button', { name: adv.apply }));
    expect(applyAdvancedTree).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'group',
        logic: 'or',
        items: [{ kind: 'rule', field: 'title', op: 'contains', value: 'Смета' }],
      }) satisfies FilterGroup,
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('защищает от двойного клика и передаёт extSnapshot при updateFilter', async () => {
    const personal = makeView({ id: '00000000-0000-4000-8000-0000000000v1', name: 'Личный' });
    let resolveUpdate: (v: SavedView) => void = () => {};
    const updateFilter = vi.fn().mockImplementation(
      () =>
        new Promise<SavedView>((resolve) => {
          resolveUpdate = resolve;
        }),
    );
    const saveFilter = vi.fn().mockResolvedValue(personal);
    const applySavedView = vi.fn();
    const extSnapshot = vi.fn(() => ({
      sort: [{ field: 'title', dir: 'asc' }],
      group: { field: 'stage' },
      totals: [{ field: 'title', fn: 'count' }],
      columns: [{ field: 'title' }],
    }));

    renderDialog(
      makeWorkspace({
        views: [personal],
        canManageCompanyDefaults: true,
        canCreateCompanyFilter: false,
        updateFilter,
        saveFilter,
        applySavedView,
        extSnapshot,
      }),
    );

    // Чекбокс «Для всех» скрыт при canCreateCompanyFilter: false.
    expect(screen.queryByLabelText(pnl.forAllEmployeesLabel)).toBeNull();

    fireEvent.click(screen.getByText('Личный'));
    const nameInput = screen.getByPlaceholderText(adv.filterNamePlaceholder) as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: 'Личный v2' } });
    const saveBtn = screen.getByRole('button', { name: adv.save });
    fireEvent.click(saveBtn);
    fireEvent.click(saveBtn);
    expect(updateFilter).toHaveBeenCalledTimes(1);
    expect(updateFilter).toHaveBeenCalledWith(
      personal.id,
      expect.objectContaining({
        name: 'Личный v2',
        sort: [{ field: 'title', dir: 'asc' }],
        group: { field: 'stage' },
        totals: [{ field: 'title', fn: 'count' }],
        columns: [{ field: 'title' }],
      }),
    );
    resolveUpdate(personal);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(listsStrings.panel.viewSaved));

    fireEvent.click(screen.getByText(pnl.builtinRecent14d));
    expect(screen.getByText(adv.readonlyBuiltinHint)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: adv.save }));
    await waitFor(() =>
      expect(saveFilter).toHaveBeenCalledWith(
        expect.objectContaining({ treeOverride: BUILTIN_TASK_RECENT_14D_TREE }),
      ),
    );
  });

  it('открывает initialEditViewId, обрабатывает ошибку сохранения, Сбросить и CSV', async () => {
    const resetAll = vi.fn();
    const onExportCsv = vi.fn();
    const onOpenApplyForAll = vi.fn();
    const saveFilter = vi.fn().mockRejectedValue(new Error('fail'));
    const view = makeView({ name: 'Стартовый' });
    const { rerenderWith } = renderDialog(
      makeWorkspace({ views: [view], canManageCompanyDefaults: true, resetAll, saveFilter }),
      { open: false, initialEditViewId: view.id, onExportCsv, onOpenApplyForAll },
    );
    rerenderWith({ open: true });

    fireEvent.click(screen.getByRole('button', { name: adv.saveAsNew }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(listsStrings.panel.saveViewError));
    fireEvent.click(screen.getByRole('button', { name: pnl.resetAll }));
    expect(resetAll).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: listsStrings.panel.exportCsv }));
    expect(onExportCsv).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: pnl.applyForAllBtn }));
    expect(onOpenApplyForAll).toHaveBeenCalledTimes(1);
  });

  it('при маунте с open=true и initialEditViewId берёт имя и дерево целевого вида, а не activeViewId', () => {
    const activeView = makeView({ id: '00000000-0000-4000-8000-0000000000v1', name: 'Активный' });
    const targetView = makeView({
      id: '00000000-0000-4000-8000-0000000000v2',
      name: 'Целевой по карандашу',
      filterTree: {
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'title', op: 'contains', value: 'маркер-цели' }],
      },
    });
    renderDialog(makeWorkspace({ views: [activeView, targetView], activeViewId: activeView.id }), {
      open: true,
      initialEditViewId: targetView.id,
    });
    const nameInput = screen.getByPlaceholderText(adv.filterNamePlaceholder) as HTMLInputElement;
    expect(nameInput.value).toBe('Целевой по карандашу');
    expect(screen.getByDisplayValue('маркер-цели')).toBeDefined();
  });
});
