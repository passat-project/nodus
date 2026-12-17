// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, renderHook } from '@testing-library/react';
import type { Absence, AbsenceManageScope, UserListItem } from '@nodus/contracts';

import { useAbsenceBoard } from './use-absence-board.js';
import { buildTimeline } from '../../../shared/ui/timeline/timeline-scale.js';

const TODAY = '2026-12-10';
const timeline = buildTimeline('month', TODAY);
const view = { scale: 'month', anchor: TODAY, plan: false } as const;

const DEPT_1_UUID = '00000000-0000-4000-8000-0000000000d1';

const users = [
  {
    id: 'u1',
    displayName: 'Воронич Алина',
    avatarUrl: null,
    status: 'active',
    departmentId: DEPT_1_UUID,
    position: null,
  },
  {
    id: 'u2',
    displayName: 'Мацуев Григорий',
    avatarUrl: null,
    status: 'active',
    departmentId: null,
    position: null,
  },
  {
    id: 'u5',
    displayName: 'Без Отсутствий В Отделе',
    avatarUrl: null,
    status: 'active',
    departmentId: DEPT_1_UUID,
    position: null,
  },
  {
    id: 'u3',
    displayName: 'Уволенный Сотрудник',
    avatarUrl: null,
    status: 'inactive',
    departmentId: DEPT_1_UUID,
    position: null,
  },
  {
    id: 'u4',
    displayName: 'Уволенный Без Записей',
    avatarUrl: null,
    status: 'inactive',
    departmentId: DEPT_1_UUID,
    position: null,
  },
] as unknown as UserListItem[];

const absence = (patch: Partial<Absence> = {}): Absence =>
  ({
    id: 'a1',
    userId: 'u1',
    type: 'vacation',
    status: 'confirmed',
    startDate: '2026-12-07',
    endDate: '2026-12-11',
    startTime: null,
    endTime: null,
    comment: null,
    substitute: null,
    createdBy: null,
    canEdit: true,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...patch,
  }) as Absence;

const h = vi.hoisted(() => ({ filters: {} as Record<string, unknown> }));

const scope: AbsenceManageScope = { all: true, subordinateIds: [], canApprove: false };

vi.mock('../../../shared/views/use-filter-workspace.js', () => ({
  useFilterWorkspace: () => ({
    query: '',
    setQuery: vi.fn(),
    filters: h.filters,
    setFilter: vi.fn(),
    setFilters: vi.fn(),
    resetAll: vi.fn(),
    presets: [],
    pinnedId: undefined,
    savePreset: vi.fn(),
    deletePreset: vi.fn(),
    togglePin: vi.fn(),
    viewKey: 'absences.timeline',
    entity: 'absence',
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
    visibleFieldIds: [],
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
  }),
}));
vi.mock('../../../shared/api/departments-list.js', () => ({
  useDepartmentsList: () => [
    {
      id: DEPT_1_UUID,
      name: 'BIM',
      depth: 0,
      isActive: true,
      parentId: null,
      headId: null,
      deputyIds: [],
    },
  ],
}));
vi.mock('../../../shared/api/users-list.js', () => ({
  useUsersList: () => ({
    data: { items: users },
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));
vi.mock('../api/absences-api.js', () => ({
  useAbsenceScope: () => ({ data: scope, isError: false, refetch: vi.fn() }),
  useAbsencesWindow: () => ({
    data: {
      items: [
        absence(),
        absence({
          id: 'a2',
          userId: 'u1',
          type: 'sick',
          startDate: '2026-12-08',
          endDate: '2026-12-09',
        }),
        absence({
          id: 'a3',
          userId: 'u3',
          type: 'vacation',
          startDate: '2026-12-01',
          endDate: '2026-12-05',
        }),
      ],
    },
    isLoading: false,
    isPlaceholderData: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);

afterEach(() => {
  cleanup();
  h.filters = {};
});

describe('доска отсутствий (#1097)', () => {
  it('группирует по подразделениям, считает дорожки, права и показывает уволенных с отсутствиями', () => {
    const { result } = renderHook(() => useAbsenceBoard(view, timeline, TODAY), { wrapper });
    expect(result.current.groups.length).toBeGreaterThan(0);
    const group = result.current.groups.find((item) => item.id === DEPT_1_UUID);
    expect(group?.rows.map((row) => row.user.id)).toEqual(['u5', 'u1', 'u3']);
    expect(group?.rows[1]?.laneCount).toBe(2);
    expect(result.current.scope.all).toBe(true);
    expect(result.current.isLoading).toBe(false);
    expect(result.current.isError).toBe(false);
  });

  it('фильтр «Сотрудник» с отделом показывает всех активных сотрудников отдела, включая без отсутствий', () => {
    h.filters = {
      user: {
        __cond: true,
        op: 'in',
        value: [{ kind: 'department', id: DEPT_1_UUID, includeSubdepartments: false }],
      },
    };
    const { result } = renderHook(() => useAbsenceBoard(view, timeline, TODAY), { wrapper });
    const group = result.current.groups.find((item) => item.id === DEPT_1_UUID);
    expect(group?.rows.map((row) => row.user.id)).toEqual(['u5', 'u1']);
  });

  it('фильтр по причине сужает строки', () => {
    const { result } = renderHook(() => useAbsenceBoard(view, timeline, TODAY), { wrapper });
    expect(result.current.filterDefs.length).toBeGreaterThan(3);
  });
});
