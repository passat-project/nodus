// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Permission } from '@nodus/contracts';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api-client.js', () => ({ api: mocks.api }));

import { useAuthStore } from '../auth-store.js';
import type { FilterState } from './list-filters.js';
import { useActorTokenLabels } from './use-actor-token-labels.js';

/** Создаёт изолированную обёртку `QueryClientProvider` для каждого теста. */
function makeWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('useActorTokenLabels', () => {
  it('догружает названия отделов, руководителей, ролей и сотрудников для токенов без labels', async () => {
    useAuthStore.setState({
      user: {
        id: 'u-me',
        email: 'a@b.by',
        displayName: 'Я',
        permissions: [Permission.DIRECTORY_READ],
      } as never,
    });
    mocks.api.mockImplementation(async (path: string) => {
      if (path.startsWith('/directory/departments/tree')) {
        return [
          {
            id: 'db547a03-0000-4000-8000-000000000001',
            name: 'Группа BIM-технологий',
            isActive: true,
            headId: null,
            deputyIds: [],
            children: [],
          },
        ];
      }
      if (path === '/directory/roles') {
        return [
          {
            id: 'a1111111-0000-4000-8000-000000000001',
            code: 'gip',
            name: 'ГИПы',
            description: null,
            isSystem: false,
            permissions: [],
            memberCount: 1,
            departmentCount: 0,
            preview: [],
          },
        ];
      }
      return { items: [], nextCursor: null };
    });

    const filters: FilterState = {
      user: {
        __cond: true,
        op: 'in',
        value: [
          {
            kind: 'department',
            id: 'db547a03-0000-4000-8000-000000000001',
            includeSubdepartments: false,
          },
          { kind: 'role', id: 'a1111111-0000-4000-8000-000000000001' },
        ],
      },
    };

    const { result } = renderHook(() => useActorTokenLabels(filters), { wrapper: makeWrapper() });

    await waitFor(() => {
      expect(result.current['dept:db547a03-0000-4000-8000-000000000001']).toBe(
        'Группа BIM-технологий',
      );
      expect(result.current['role:a1111111-0000-4000-8000-000000000001']).toBe('ГИПы');
    });
  });

  it('не запрашивает справочники оргструктуры без DIRECTORY_READ', () => {
    useAuthStore.setState({
      user: { id: 'u-me', email: 'a@b.by', displayName: 'Я', permissions: [] } as never,
    });
    const deptId = 'db547a03-0000-4000-8000-000000000001';
    const filtersWithoutRead: FilterState = {
      user: {
        __cond: true,
        op: 'in',
        value: [{ kind: 'department', id: deptId, includeSubdepartments: false }],
      },
    };
    const { result } = renderHook(() => useActorTokenLabels(filtersWithoutRead), {
      wrapper: makeWrapper(),
    });
    expect(result.current).toEqual({});
    expect(mocks.api).not.toHaveBeenCalled();
  });

  it('не запрашивает справочники оргструктуры с DIRECTORY_READ, если labels уже заполнены', () => {
    useAuthStore.setState({
      user: {
        id: 'u-me',
        email: 'a@b.by',
        displayName: 'Я',
        permissions: [Permission.DIRECTORY_READ],
      } as never,
    });
    const deptId = 'db547a03-0000-4000-8000-000000000001';
    const filtersWithLabels: FilterState = {
      user: {
        __cond: true,
        op: 'in',
        value: [{ kind: 'department', id: deptId, includeSubdepartments: false }],
        labels: { [`dept:${deptId}`]: 'Группа BIM-технологий' },
      },
    };
    const { result } = renderHook(() => useActorTokenLabels(filtersWithLabels), {
      wrapper: makeWrapper(),
    });
    expect(result.current).toEqual({});
    expect(mocks.api).not.toHaveBeenCalled();
  });

  it('безопасно возвращает пустую карту без QueryClientProvider', () => {
    useAuthStore.setState({
      user: {
        id: 'u-me',
        email: 'a@b.by',
        displayName: 'Я',
        permissions: [Permission.DIRECTORY_READ],
      } as never,
    });
    const filters: FilterState = {
      user: {
        __cond: true,
        op: 'in',
        value: [
          {
            kind: 'department',
            id: 'db547a03-0000-4000-8000-000000000001',
            includeSubdepartments: false,
          },
        ],
      },
    };
    const { result } = renderHook(() => useActorTokenLabels(filters));
    expect(result.current).toEqual({});
    expect(mocks.api).not.toHaveBeenCalled();
  });

  it('запрашивает /directory/users с includeInactive=true и резолвит имя уволенного без отравления кэша (#1873)', async () => {
    const FORMER_ID = '00000000-0000-4000-8000-000000000777';
    useAuthStore.setState({
      user: { id: 'u-me', email: 'a@b.by', displayName: 'Я', permissions: [] } as never,
    });
    mocks.api.mockResolvedValue({
      items: [{ id: FORMER_ID, displayName: 'Бывший Сергей', status: 'deactivated' }],
      nextCursor: null,
    });
    const filters: FilterState = {
      assignee: {
        __cond: true,
        op: 'in',
        value: [{ kind: 'user', id: FORMER_ID }],
      },
    };
    const { result } = renderHook(() => useActorTokenLabels(filters), { wrapper: makeWrapper() });
    await waitFor(() => {
      expect(result.current[`user:${FORMER_ID}`]).toBe('Бывший Сергей');
    });
    expect(mocks.api).toHaveBeenCalledWith(expect.stringContaining('includeInactive=true'));
  });
});
