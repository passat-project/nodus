// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FilterGroup } from '@nodus/contracts';

const apiSpy = vi.hoisted(() => vi.fn());

vi.mock('../api-client.js', () => ({
  api: apiSpy,
}));

import { useFilteredUsersList } from './users-filtered-list.js';

afterEach(() => {
  cleanup();
  apiSpy.mockReset();
});

describe('useFilteredUsersList (#1749)', () => {
  it('добирает страницы по nextCursor и пробрасывает search, filterTree и viewId', async () => {
    apiSpy
      .mockResolvedValueOnce({
        items: [{ id: 'u1', displayName: 'Иванов' }],
        nextCursor: 'cur-2',
      })
      .mockResolvedValueOnce({
        items: [{ id: 'u2', displayName: 'Петров' }],
        nextCursor: null,
      });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const filterTree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: 'status', op: 'eq', value: 'active' }],
    };

    const { result } = renderHook(
      () => useFilteredUsersList({ search: 'Ив', filterTree, viewId: 'v-1' }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.items).toHaveLength(2);
    expect(apiSpy).toHaveBeenCalledTimes(2);
    expect(String(apiSpy.mock.calls[0]?.[0])).toContain('filterTree=');
    expect(String(apiSpy.mock.calls[0]?.[0])).toContain('search=');
    expect(String(apiSpy.mock.calls[0]?.[0])).toContain('viewId=v-1');
    expect(String(apiSpy.mock.calls[1]?.[0])).toContain('cursor=cur-2');
  });
});
