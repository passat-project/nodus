// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
import type { FilterFieldDef } from './list-filters.js';
import type { FilterWorkspaceState } from './use-filter-workspace.js';

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

/** Набор тестовых полей для диалога расширенного фильтра. */
const DEFS: FilterFieldDef<unknown>[] = [
  { id: 'title', label: 'Название', type: 'text', match: () => true },
  {
    id: 'stage',
    label: 'Статус',
    type: 'select',
    options: [{ value: 'open', label: 'Открыта' }],
    match: () => true,
  },
];

/** Фабрика сохранённого вида фильтра для тестов. */
function makeView(patch: Partial<SavedView> = {}): SavedView {
  return {
    id: '00000000-0000-4000-8000-0000000000v1',
    name: 'Мои открытые',
    entity: 'task',
    scope: { kind: 'journal' },
    level: 'personal',
    filter: {},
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

/** Создаёт минимальное состояние рабочего пространства фильтров. */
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
  };
}

/** Строит дерево провайдеров с `AdvancedFilterDialog` для render/rerender. */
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

/** Оборачивает `AdvancedFilterDialog` в провайдеры React Query и Tooltip. */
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

  it('переключает И/ИЛИ, добавляет и удаляет правила и вложенную группу, применяет дерево', () => {
    const applyAdvancedTree = vi.fn();
    const { onOpenChange } = renderDialog(makeWorkspace({ applyAdvancedTree }));

    expect(screen.getByText(adv.emptyRulesHint)).toBeDefined();
    // Переключаем корневую логику на ИЛИ.
    fireEvent.click(screen.getByRole('button', { name: adv.logicOrShort }));
    // Добавляем корневое правило и вложенную группу.
    fireEvent.click(screen.getByRole('button', { name: adv.addRule }));
    fireEvent.click(screen.getByRole('button', { name: adv.addGroup }));
    // В группе переключаем логику на ИЛИ и добавляем ещё правило внутрь группы.
    const orButtons = screen.getAllByRole('button', { name: adv.logicOrShort });
    fireEvent.click(orButtons[1]!);
    const addRuleButtons = screen.getAllByRole('button', { name: adv.addRule });
    fireEvent.click(addRuleButtons[0]!);
    expect(screen.getAllByLabelText(adv.removeRule).length).toBe(3);

    // Удаляем одно правило и всю вложенную группу.
    fireEvent.click(screen.getAllByLabelText(adv.removeRule)[0]!);
    fireEvent.click(screen.getByLabelText(adv.removeGroup));
    expect(screen.queryAllByLabelText(adv.removeRule)).toHaveLength(0);

    // Добавляем правило и нажимаем «Применить».
    fireEvent.click(screen.getByRole('button', { name: adv.addRule }));
    fireEvent.click(screen.getByRole('button', { name: adv.apply }));
    expect(applyAdvancedTree).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'group',
        logic: 'or',
        items: [{ kind: 'rule', field: 'title', op: 'contains' }],
      }) satisfies FilterGroup,
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('выбирает существующий вид, встроенный recent_14d и создаёт новый фильтр', async () => {
    const personal = makeView({ id: '00000000-0000-4000-8000-0000000000v1', name: 'Личный' });
    const company = makeView({
      id: '00000000-0000-4000-8000-0000000000v2',
      name: 'Общий',
      level: 'company',
      includeColumns: true,
    });
    const updateFilter = vi.fn().mockResolvedValue(personal);
    const saveFilter = vi.fn().mockResolvedValue(personal);
    const applySavedView = vi.fn();

    renderDialog(
      makeWorkspace({
        views: [personal, company],
        canManageCompanyDefaults: true,
        updateFilter,
        saveFilter,
        applySavedView,
      }),
    );

    // Выбираем личный вид и обновляем его.
    fireEvent.click(screen.getByText('Личный'));
    const nameInput = screen.getByPlaceholderText(adv.filterNamePlaceholder) as HTMLInputElement;
    expect(nameInput.value).toBe('Личный');
    fireEvent.change(nameInput, { target: { value: 'Личный v2' } });
    fireEvent.click(screen.getByRole('button', { name: adv.save }));
    await waitFor(() => expect(updateFilter).toHaveBeenCalledTimes(1));
    expect(toast.success).toHaveBeenCalledWith(listsStrings.panel.viewSaved);

    // Выбираем встроенный recent_14d — видим подсказку readonly и сохраняем как новый.
    fireEvent.click(screen.getByText(pnl.builtinRecent14d));
    expect(screen.getByText(adv.readonlyBuiltinHint)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: adv.save }));
    await waitFor(() =>
      expect(saveFilter).toHaveBeenCalledWith(
        expect.objectContaining({ treeOverride: BUILTIN_TASK_RECENT_14D_TREE }),
      ),
    );

    // Нажимаем «Новый фильтр», включаем чекбоксы колонок и «Для всех».
    fireEvent.click(screen.getByRole('button', { name: adv.newFilter }));
    expect(nameInput.value).toBe('');
    fireEvent.change(nameInput, { target: { value: 'Новый общий' } });
    fireEvent.click(screen.getByLabelText(pnl.includeColumnsLabel));
    fireEvent.click(screen.getByLabelText(pnl.forAllEmployeesLabel));
    fireEvent.click(screen.getByRole('button', { name: adv.save }));
    await waitFor(() =>
      expect(saveFilter).toHaveBeenLastCalledWith(
        expect.objectContaining({ name: 'Новый общий', includeColumns: true, forAll: true }),
      ),
    );
  });

  it('открывает initialEditViewId при переходе open, обрабатывает ошибку сохранения, Сбросить и CSV', async () => {
    const resetAll = vi.fn();
    const onExportCsv = vi.fn();
    const onOpenApplyForAll = vi.fn();
    const saveFilter = vi.fn().mockRejectedValue(new Error('fail'));
    const view = makeView({ name: 'Стартовый' });
    const ws = makeWorkspace({
      views: [view],
      canManageCompanyDefaults: true,
      resetAll,
      saveFilter,
    });
    const { rerenderWith } = renderDialog(ws, {
      open: false,
      initialEditViewId: view.id,
      onExportCsv,
      onOpenApplyForAll,
    });
    rerenderWith({ open: true });

    // Ошибка сохранения при нажатии «Сохранить как новый» показывает toast.error.
    fireEvent.click(screen.getByRole('button', { name: adv.saveAsNew }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(listsStrings.panel.saveViewError));

    // Сброс, CSV и Применить для всех.
    fireEvent.click(screen.getByRole('button', { name: pnl.resetAll }));
    expect(resetAll).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: listsStrings.panel.exportCsv }));
    expect(onExportCsv).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: pnl.applyForAllBtn }));
    expect(onOpenApplyForAll).toHaveBeenCalledTimes(1);
  });
});
