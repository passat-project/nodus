// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const apiMock = vi.fn();

vi.mock('../api-client.js', () => ({
  api: (...args: unknown[]) => apiMock(...args),
  ApiError: class extends Error {
    status = 500;
  },
}));
vi.mock('../api/api-mock-config.js', () => ({ isDomainMocked: () => true }));
vi.mock('../api/module-available.js', () => ({ useModuleEnabled: () => true }));
vi.mock('../socket/socket-status-store.js', () => ({
  useSocketStatusStore: (sel: (s: { connected: boolean }) => boolean) => sel({ connected: true }),
}));

import { chatKeys } from './chat-keys.js';
import { useProjectSpaceConversations, useProjectSpaceSummary } from './project-space-queries.js';
import { useProjectVault, useProjectVaultCounts } from './vault-api.js';

afterEach(() => {
  apiMock.mockReset();
});

function makeWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
}

describe('хуки пространства проекта и агрегированной витрины (#1510)', () => {
  it('useProjectSpaceSummary и useProjectSpaceConversations формируют корректные URL с фильтрами', async () => {
    apiMock
      .mockResolvedValueOnce({ tasksUnread: {}, lettersUnread: {}, hasLetters: false })
      .mockResolvedValueOnce({ items: [], nextCursor: null });

    const wrapper = makeWrapper();
    renderHook(() => useProjectSpaceSummary('proj-1', true), { wrapper });
    renderHook(
      () =>
        useProjectSpaceConversations('proj-1', 'task', {
          search: 'кровля',
          includeClosed: true,
          unreadOnly: true,
        }),
      { wrapper },
    );

    await waitFor(() => expect(apiMock).toHaveBeenCalledTimes(2));
    expect(apiMock).toHaveBeenCalledWith('/chat/projects/proj-1/space-summary');
    expect(apiMock).toHaveBeenCalledWith(
      '/chat/projects/proj-1/conversations?kind=task&search=%D0%BA%D1%80%D0%BE%D0%B2%D0%BB%D1%8F&includeClosed=true&unreadOnly=true',
    );
  });

  it('«• Новые» проекта переспрашивает список при включении, даже если кэш свежий (#2000)', async () => {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
    });
    qc.setQueryData(chatKeys.projectConversations('proj-1', 'task', undefined, false, true), {
      pages: [{ items: [], nextCursor: null }],
      pageParams: [null],
    });
    apiMock.mockResolvedValueOnce({ items: [], nextCursor: null });
    const freshWrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    renderHook(() => useProjectSpaceConversations('proj-1', 'task', { unreadOnly: true }), {
      wrapper: freshWrapper,
    });

    await waitFor(() => expect(apiMock).toHaveBeenCalledTimes(1));
  });

  it('useProjectVaultCounts и useProjectVault вызывают /chat/projects/:id/attachments*', async () => {
    apiMock
      .mockResolvedValueOnce({ image: 1, video: 0, audio: 0, document: 0, link: 0 })
      .mockResolvedValueOnce({ items: [], nextCursor: null, counts: {} });

    const wrapper = makeWrapper();
    renderHook(() => useProjectVaultCounts('proj-1', true), { wrapper });
    renderHook(() => useProjectVault('proj-1', 'image', true), { wrapper });

    await waitFor(() => expect(apiMock).toHaveBeenCalledTimes(2));
    expect(apiMock).toHaveBeenCalledWith('/chat/projects/proj-1/attachments/counts');
    expect(apiMock).toHaveBeenCalledWith('/chat/projects/proj-1/attachments?type=image&limit=60');
  });
});
