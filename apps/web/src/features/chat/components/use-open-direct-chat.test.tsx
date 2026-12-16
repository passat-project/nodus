// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationListItem } from '@nodus/contracts';

import { useOpenDirectChat } from './use-open-direct-chat.js';

const apiSpy = vi.fn();
const warmSpy = vi.fn();
const invalidateSpy = vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined);

vi.mock('../../../shared/api-client.js', () => ({
  api: (...args: unknown[]) => apiSpy(...args),
}));
vi.mock('../../../shared/chat/conversation-list-invalidation.js', () => ({
  warmDirectConversationCache: (...args: unknown[]) => warmSpy(...args),
  invalidateConversationLists: (...args: unknown[]) => invalidateSpy(...args),
}));

const DM_CONV = {
  id: '00000000-0000-4000-8000-0000000000d1',
  type: 'direct',
  title: null,
  avatarUrl: null,
  myRole: 'member',
  membersCount: 2,
  membersPreview: [],
  permissions: {},
  readOnly: false,
  hidden: false,
} as unknown as ConversationListItem;

describe('useOpenDirectChat (#1589)', () => {
  beforeEach(() => {
    apiSpy.mockReset();
    warmSpy.mockReset();
    invalidateSpy.mockClear();
  });
  afterEach(cleanup);

  function wrap() {
    const client = new QueryClient();
    return ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
  }

  it('прогревает кэш и НЕ отправляет PATCH hidden для видимой лички', async () => {
    apiSpy.mockResolvedValueOnce(DM_CONV);
    const setQuery = vi.fn();
    const setSearchFocused = vi.fn();
    const onSelectConversation = vi.fn();

    const { result } = renderHook(
      () => useOpenDirectChat({ setQuery, setSearchFocused, onSelectConversation }),
      { wrapper: wrap() },
    );

    await act(async () => {
      await result.current.openDirectChat('u-1');
    });

    expect(apiSpy).toHaveBeenCalledTimes(1);
    expect(apiSpy).toHaveBeenCalledWith('/chat/conversations/direct/u-1', { method: 'POST' });
    expect(warmSpy).toHaveBeenCalledWith(expect.anything(), DM_CONV);
    expect(setQuery).toHaveBeenCalledWith('');
    expect(setSearchFocused).toHaveBeenCalledWith(false);
    expect(onSelectConversation).toHaveBeenCalledWith(DM_CONV.id, 'direct');
  });

  it('раскрывает скрытую личку через PATCH, а ошибку сбрасывает чисто', async () => {
    apiSpy
      .mockResolvedValueOnce({ ...DM_CONV, hidden: true })
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new Error('network'));
    const setQuery = vi.fn();
    const setSearchFocused = vi.fn();
    const onSelectConversation = vi.fn();

    const { result } = renderHook(
      () => useOpenDirectChat({ setQuery, setSearchFocused, onSelectConversation }),
      { wrapper: wrap() },
    );

    await act(async () => {
      await result.current.openDirectChat('u-2');
    });
    expect(apiSpy).toHaveBeenNthCalledWith(2, `/chat/conversations/${DM_CONV.id}`, {
      method: 'PATCH',
      body: { hidden: false },
    });
    expect(warmSpy).toHaveBeenCalledWith(expect.anything(), { ...DM_CONV, hidden: false });

    await act(async () => {
      await result.current.openDirectChat('u-3');
    });
    expect(onSelectConversation).toHaveBeenCalledTimes(1);

    apiSpy.mockResolvedValueOnce({});
    await act(async () => {
      await result.current.revealAndOpen({ ...DM_CONV, hidden: true });
    });
    expect(invalidateSpy).toHaveBeenCalled();
    expect(onSelectConversation).toHaveBeenCalledTimes(2);
  });
});
