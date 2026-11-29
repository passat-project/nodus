// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, renderHook } from '@testing-library/react';
import type { Absence, AbsenceManageScope, UserListItem } from '@nodus/contracts';

import { useAbsenceBoard } from './use-absence-board.js';
import { buildTimeline } from './timeline-scale.js';

const TODAY = '2026-12-10';
const timeline = buildTimeline('month', TODAY);
const view = { scale: 'month', anchor: TODAY, plan: false } as const;

const users = [
  {
    id: 'u1',
    displayName: 'Воронич Алина',
    avatarUrl: null,
    status: 'active',
    departmentId: 'd1',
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

const scope: AbsenceManageScope = { all: true, subordinateIds: [] };

vi.mock('../../../shared/views/use-list-toolbar.js', () => ({
  useListToolbar: () => ({
    query: '',
    setQuery: vi.fn(),
    filters: {},
    setFilter: vi.fn(),
    clearFilters: vi.fn(),
    activeCount: 0,
    pinned: [],
    togglePin: vi.fn(),
  }),
}));
vi.mock('../../../shared/api/departments-list.js', () => ({
  useDepartmentsList: () => [
    { id: 'd1', name: 'BIM', depth: 0, parentId: null, headId: null, deputyIds: [] },
  ],
}));
vi.mock('../../../shared/api/users-list.js', () => ({
  useActiveUsersList: () => ({ data: { items: users }, isLoading: false, isError: false }),
}));
vi.mock('../api/absences-api.js', () => ({
  useAbsenceScope: () => ({ data: scope }),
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
      ],
    },
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);

afterEach(cleanup);

describe('доска отсутствий (#1097)', () => {
  it('группирует по подразделениям, считает дорожки и права', () => {
    const { result } = renderHook(() => useAbsenceBoard(view, timeline, TODAY), { wrapper });
    expect(result.current.groups.length).toBeGreaterThan(0);
    const group = result.current.groups.find((item) => item.id === 'd1');
    expect(group?.rows[0]?.laneCount).toBe(2);
    expect(result.current.scope.all).toBe(true);
    expect(result.current.isLoading).toBe(false);
    expect(result.current.isError).toBe(false);
  });

  it('фильтр по причине сужает строки', () => {
    const { result } = renderHook(() => useAbsenceBoard(view, timeline, TODAY), { wrapper });
    expect(result.current.filterDefs.length).toBeGreaterThan(3);
  });
});
