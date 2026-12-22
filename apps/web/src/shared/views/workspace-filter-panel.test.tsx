// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { filtersStrings, listsStrings } from '@nodus/contracts';
import { TooltipProvider } from '@nodus/ui/components/tooltip';

import type { FilterFieldDef } from './list-filters.js';
import type { FilterWorkspaceState } from './use-filter-workspace.js';
import { WorkspaceFilterPanel } from './workspace-filter-panel.js';

const defs: FilterFieldDef<unknown>[] = [
  { id: 'stage', label: 'Стадия', type: 'select', options: [], match: () => true },
  { id: 'deadline', label: 'Крайний срок', type: 'dateRange', match: () => true },
  { id: 'priority', label: 'Приоритет', type: 'select', options: [], match: () => true },
  { id: 'title', label: 'Название', type: 'text', match: () => true },
];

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
    visibleFieldIds: ['stage', 'deadline'],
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

function renderPanel(
  workspace: FilterWorkspaceState,
  onOpenAdvanced = vi.fn(),
  onOpenApplyForAll = vi.fn(),
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <WorkspaceFilterPanel
          workspace={workspace}
          defs={defs}
          onOpenAdvanced={onOpenAdvanced}
          onOpenApplyForAll={onOpenApplyForAll}
        />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => cleanup());

describe('WorkspaceFilterPanel (#1319)', () => {
  it('показывает только выбранные видимые поля и не дублирует «Сохранить как вид»', () => {
    const ws = makeWorkspace();
    renderPanel(ws);

    expect(screen.getByText('Стадия')).toBeDefined();
    expect(screen.getByText('Крайний срок')).toBeDefined();
    expect(screen.queryByText('Приоритет')).toBeNull();
    expect(screen.queryByText('Название')).toBeNull();
    expect(screen.queryByText(listsStrings.panel.saveView)).toBeNull();
    expect(screen.queryByText(filtersStrings.panel.applyForAllBtn)).toBeNull();
  });

  it('у администратора показывает «Применить для всех» и вызывает колбэк', () => {
    const onOpenApply = vi.fn();
    const ws = makeWorkspace({ canManageCompanyDefaults: true });
    renderPanel(ws, vi.fn(), onOpenApply);

    const btn = screen.getByText(filtersStrings.panel.applyForAllBtn);
    fireEvent.click(btn);
    expect(onOpenApply).toHaveBeenCalledTimes(1);
  });

  it('скрывает «Применить для всех» при canCreateCompanyFilter: false (проект/реестр)', () => {
    const ws = makeWorkspace({ canManageCompanyDefaults: true, canCreateCompanyFilter: false });
    renderPanel(ws);
    expect(screen.queryByText(filtersStrings.panel.applyForAllBtn)).toBeNull();
  });

  it('кнопка скрытия поля вызывает hideVisibleField', () => {
    const hideVisibleField = vi.fn();
    const ws = makeWorkspace({ hideVisibleField });
    renderPanel(ws);

    const hideBtn = screen.getByLabelText(`${filtersStrings.panel.hideField}: Стадия`);
    fireEvent.click(hideBtn);
    expect(hideVisibleField).toHaveBeenCalledWith('stage');
  });

  it('кнопка «Расширенный фильтр» открывает диалог', () => {
    const onOpenAdvanced = vi.fn();
    const ws = makeWorkspace();
    renderPanel(ws, onOpenAdvanced);

    fireEvent.click(screen.getByText(filtersStrings.panel.advancedFilterLink));
    expect(onOpenAdvanced).toHaveBeenCalledTimes(1);
  });
});
