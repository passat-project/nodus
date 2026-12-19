// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';

const state = vi.hoisted(() => ({
  api: vi.fn(),
  stopIfConversation: vi.fn(),
  forgetRemovedConversation: vi.fn(() => ['space-1']),
  invalidateConversationLists: vi.fn(),
  invalidateProjectSpaceAll: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('../api-client.js', () => ({ api: state.api }));
vi.mock('./voice/voice-player-store.js', () => ({
  useVoicePlayerStore: { getState: () => ({ stopIfConversation: state.stopIfConversation }) },
}));
vi.mock('./conversation-list-invalidation.js', () => ({
  forgetRemovedConversation: state.forgetRemovedConversation,
  invalidateConversationLists: state.invalidateConversationLists,
  invalidateProjectSpaceAll: state.invalidateProjectSpaceAll,
}));

import { useDeleteConversation, useLeaveConversation } from './manage-api.js';

function makeWrapper(client: QueryClient) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

describe('manage-api: выход и удаление беседы (#1687, #1688)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.api.mockResolvedValue(undefined);
  });

  it('useLeaveConversation чистит кэш, останавливает плеер и показывает тост при успехе и ошибке', async () => {
    const client = new QueryClient();
    const { result } = renderHook(() => useLeaveConversation(), {
      wrapper: makeWrapper(client),
    });

    await act(async () => {
      await result.current.mutateAsync({ id: 'c1', isChannel: true });
    });

    expect(state.api).toHaveBeenCalledWith('/chat/conversations/c1/leave', { method: 'POST' });
    expect(state.stopIfConversation).toHaveBeenCalledWith('c1');
    expect(state.forgetRemovedConversation).toHaveBeenCalledWith(client, 'c1');
    expect(state.invalidateConversationLists).toHaveBeenCalledWith(client);
    expect(state.invalidateProjectSpaceAll).toHaveBeenCalledWith(client, 'space-1');
    expect(toast.success).toHaveBeenCalledTimes(1);

    state.api.mockRejectedValueOnce(new Error('fail'));
    await act(async () => {
      await expect(result.current.mutateAsync({ id: 'c1' })).rejects.toThrow('fail');
    });
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it('useDeleteConversation отправляет DELETE, чистит кэш и инвалидирует избранное', async () => {
    const client = new QueryClient();
    const invalidateSpy = vi.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useDeleteConversation(), {
      wrapper: makeWrapper(client),
    });

    await act(async () => {
      await result.current.mutateAsync({ id: 'c2', isChannel: false });
    });

    expect(state.api).toHaveBeenCalledWith('/chat/conversations/c2', { method: 'DELETE' });
    expect(state.stopIfConversation).toHaveBeenCalledWith('c2');
    expect(state.forgetRemovedConversation).toHaveBeenCalledWith(client, 'c2');
    expect(state.invalidateProjectSpaceAll).toHaveBeenCalledWith(client, 'space-1');
    expect(invalidateSpy).toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledTimes(1);

    state.api.mockRejectedValueOnce(new Error('fail'));
    await act(async () => {
      await expect(result.current.mutateAsync({ id: 'c2', isChannel: true })).rejects.toThrow(
        'fail',
      );
    });
    expect(toast.error).toHaveBeenCalledTimes(1);
  });
});
