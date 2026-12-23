// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

const { apiMock } = vi.hoisted(() => ({ apiMock: vi.fn() }));

vi.mock('../api-client.js', () => ({
  api: apiMock,
}));

import { fetchAllProjectMemberIds, projectsKeys, useProjectMemberIds } from './projects-list.js';

/** Unit-тесты загрузки списка участников закрытого проекта для пикера людей (#1794). */
describe('fetchAllProjectMemberIds & useProjectMemberIds (#1794)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('fetchAllProjectMemberIds обходит страницы курсором и дедуплицирует id', async () => {
    apiMock
      .mockResolvedValueOnce({
        items: [{ user: { id: 'u-1' } }, { user: { id: 'u-2' } }],
        nextCursor: 'c-2',
      })
      .mockResolvedValueOnce({
        items: [{ user: { id: 'u-2' } }, { user: { id: 'u-3' } }],
        nextCursor: null,
      });

    const ids = await fetchAllProjectMemberIds('p-1');
    expect(ids).toEqual(['u-1', 'u-2', 'u-3']);
    expect(apiMock).toHaveBeenCalledTimes(2);
    expect(projectsKeys.externalTaskMembers('p-1')).toEqual([
      'projects',
      'external-task-members',
      'p-1',
    ]);
  });

  it('useProjectMemberIds возвращает Set id при enabled=true', async () => {
    apiMock.mockResolvedValueOnce({
      items: [{ user: { id: 'u-10' } }],
      nextCursor: null,
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(() => useProjectMemberIds('p-1', true), { wrapper });
    await waitFor(() => expect(result.current.memberIds?.has('u-10')).toBe(true));
  });
});
