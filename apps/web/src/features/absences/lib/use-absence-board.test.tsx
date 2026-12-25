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
const U3_UUID = '00000000-0000-4000-8000-000000000003';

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
    id: U3_UUID,
    displayName: 'Уволенный Сотрудник',
    avatarUrl: null,
    status: 'deactivated',
    departmentId: DEPT_1_UUID,
    position: null,
  },
  {
    id: 'u4',
    displayName: 'Уволенный Без Записей',
    avatarUrl: null,
    status: 'deactivated',
    departmentId: DEPT_1_UUID,
    position: null,
  },
  {
    id: 'u6',
    displayName: 'Приглашённый Новичок',
    avatarUrl: null,
    status: 'invited',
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
          userId: U3_UUID,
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

describe('доска отсутствий (#1097, #1873)', () => {
  it('группирует по подразделениям, считает дорожки, права и по умолчанию скрывает уволенных и приглашённых', () => {
    const { result } = renderHook(() => useAbsenceBoard(view, timeline, TODAY), { wrapper });
    expect(result.current.groups.length).toBeGreaterThan(0);
    const group = result.current.groups.find((item) => item.id === DEPT_1_UUID);
    expect(group?.rows.map((row) => row.user.id)).toEqual(['u5', 'u1']);
    expect(group?.rows[1]?.laneCount).toBe(2);
    expect(result.current.scope.all).toBe(true);
    expect(result.current.isLoading).toBe(false);
    expect(result.current.isError).toBe(false);
  });

  it('фильтр «Уволенные» включает уволенных с отсутствиями («Включая» и «Только уволенные») без приглашённых (#1873)', () => {
    h.filters = { deactivated: 'include' };
    const { result: inc } = renderHook(() => useAbsenceBoard(view, timeline, TODAY), { wrapper });
    const incGroup = inc.current.groups.find((item) => item.id === DEPT_1_UUID);
    expect(incGroup?.rows.map((row) => row.user.id)).toEqual(['u5', 'u1', U3_UUID]);

    h.filters = { deactivated: 'only' };
    const { result: only } = renderHook(() => useAbsenceBoard(view, timeline, TODAY), { wrapper });
    const onlyGroup = only.current.groups.find((item) => item.id === DEPT_1_UUID);
    expect(onlyGroup?.rows.map((row) => row.user.id)).toEqual([U3_UUID]);
  });

  it('явный выбор уволенного по фамилии в фильтре «Сотрудник» показывает его строку на графике (#1873)', () => {
    h.filters = {
      user: {
        __cond: true,
        op: 'in',
        value: [{ kind: 'user', id: U3_UUID }],
      },
    };
    const { result } = renderHook(() => useAbsenceBoard(view, timeline, TODAY), { wrapper });
    const group = result.current.groups.find((item) => item.id === DEPT_1_UUID);
    expect(group?.rows.map((row) => row.user.id)).toEqual([U3_UUID]);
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
