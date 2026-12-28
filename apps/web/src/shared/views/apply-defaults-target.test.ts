import { describe, expect, it, vi } from 'vitest';
import { BUILTIN_TASK_RECENT_14D_ID, type FilterGroup, type SavedView } from '@nodus/contracts';

import { resolveApplyDefaultsTarget } from './apply-defaults-target.js';
import type { FilterWorkspaceState } from './use-filter-workspace.js';

const TREE_A: FilterGroup = {
  kind: 'group',
  logic: 'and',
  items: [{ kind: 'rule', field: 'status', op: 'eq', value: 'active' }],
};

const TREE_B: FilterGroup = {
  kind: 'group',
  logic: 'and',
  items: [{ kind: 'rule', field: 'status', op: 'eq', value: 'invited' }],
};

const COMPANY_VIEW: SavedView = {
  id: '00000000-0000-4000-8000-000000000101',
  name: 'Активные',
  entity: 'employee',
  scope: { kind: 'journal', viewKey: 'directory.employees' },
  level: 'company',
  filter: [],
  filterTree: TREE_A,
  includeColumns: false,
  sort: [],
  totals: [],
  columns: [],
  createdAt: '2026-12-01T00:00:00.000Z',
  createdBy: null,
};

const PERSONAL_VIEW: SavedView = {
  ...COMPANY_VIEW,
  id: '00000000-0000-4000-8000-000000000102',
  name: 'Личный',
  level: 'personal',
};

function makeWs(patch: Partial<FilterWorkspaceState> = {}): FilterWorkspaceState {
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
    viewKey: 'directory.employees',
    entity: 'employee',
    views: [COMPANY_VIEW, PERSONAL_VIEW],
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
    visibleFieldIds: ['status'],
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
    advancedEnabled: true,
    isLoadingWorkspace: false,
    ...patch,
  };
}

describe('resolveApplyDefaultsTarget (#1744)', () => {
  it('распознаёт draft из Расширенного фильтра (builtin, совпавший company/personal, изменённый черновик, пустой)', () => {
    expect(
      resolveApplyDefaultsTarget({
        workspace: makeWs(),
        draft: {
          editingViewId: null,
          editingBuiltin: BUILTIN_TASK_RECENT_14D_ID,
          name: '',
          includeColumns: false,
          tree: null,
        },
      }),
    ).toMatchObject({ kind: 'builtin', builtinId: BUILTIN_TASK_RECENT_14D_ID });

    expect(
      resolveApplyDefaultsTarget({
        workspace: makeWs(),
        draft: {
          editingViewId: COMPANY_VIEW.id,
          editingBuiltin: null,
          name: COMPANY_VIEW.name,
          includeColumns: false,
          tree: TREE_A,
        },
      }),
    ).toEqual({ kind: 'company', view: COMPANY_VIEW });

    expect(
      resolveApplyDefaultsTarget({
        workspace: makeWs(),
        draft: {
          editingViewId: PERSONAL_VIEW.id,
          editingBuiltin: null,
          name: PERSONAL_VIEW.name,
          includeColumns: false,
          tree: TREE_A,
        },
      }),
    ).toEqual({ kind: 'personal', view: PERSONAL_VIEW });

    expect(
      resolveApplyDefaultsTarget({
        workspace: makeWs(),
        draft: {
          editingViewId: COMPANY_VIEW.id,
          editingBuiltin: null,
          name: '  Изменённый  ',
          includeColumns: true,
          tree: TREE_B,
        },
      }),
    ).toEqual({ kind: 'draft', suggestedName: 'Изменённый', tree: TREE_B, includeColumns: true });

    expect(
      resolveApplyDefaultsTarget({
        workspace: makeWs(),
        draft: {
          editingViewId: COMPANY_VIEW.id,
          editingBuiltin: null,
          name: 'С чужими',
          includeColumns: false,
          taskScope: 'all',
          tree: TREE_A,
        },
      }),
    ).toEqual({
      kind: 'draft',
      suggestedName: 'С чужими',
      tree: TREE_A,
      includeColumns: false,
      taskScope: 'all',
    });

    expect(
      resolveApplyDefaultsTarget({
        workspace: makeWs(),
        draft: {
          editingViewId: null,
          editingBuiltin: null,
          name: '',
          includeColumns: false,
          tree: { kind: 'group', logic: 'and', items: [] },
        },
      }),
    ).toEqual({ kind: 'clear' });
  });

  it('распознаёт цель из быстрого поповера (company, personal, builtin, draft, clear)', () => {
    expect(
      resolveApplyDefaultsTarget({
        workspace: makeWs({ activeViewId: COMPANY_VIEW.id }),
      }),
    ).toEqual({ kind: 'company', view: COMPANY_VIEW });

    expect(
      resolveApplyDefaultsTarget({
        workspace: makeWs({ activeViewId: PERSONAL_VIEW.id }),
      }),
    ).toEqual({ kind: 'personal', view: PERSONAL_VIEW });

    expect(
      resolveApplyDefaultsTarget({
        workspace: makeWs({ activeBuiltinId: 'open_only' }),
        builtinPresets: [{ id: 'open_only', name: 'Только открытые', state: {} }],
      }),
    ).toEqual({ kind: 'builtin', builtinId: 'open_only', label: 'Только открытые' });

    expect(
      resolveApplyDefaultsTarget({
        workspace: makeWs({
          serverFilter: {
            filterTree: TREE_A,
            fullTree: TREE_A,
            viewId: undefined,
            closedSliceDays: null,
            exceedsUrlLimit: false,
          },
        }),
      }),
    ).toEqual({ kind: 'draft', suggestedName: '', tree: TREE_A, includeColumns: false });

    expect(resolveApplyDefaultsTarget({ workspace: makeWs() })).toEqual({ kind: 'clear' });
  });
});
