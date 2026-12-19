// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { ConversationListItem } from '@nodus/contracts';

import { chatKeys } from './chat-keys.js';
import { useRemovedConversationRedirect } from './use-removed-conversation-redirect.js';

function makeWrapper(client: QueryClient) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

describe('useRemovedConversationRedirect (#1687, #1688)', () => {
  it('вызывает onConversationRemoved, если беседа исчезла и в lookup стоит null', () => {
    const client = new QueryClient();
    client.setQueryData(chatKeys.conversationLookup('c1'), null);
    const onRemoved = vi.fn();

    renderHook(() => useRemovedConversationRedirect('c1', null, onRemoved), {
      wrapper: makeWrapper(client),
    });

    expect(onRemoved).toHaveBeenCalledTimes(1);
  });

  it('не вызывает callback, если беседа ещё активна или lookup не равен null', () => {
    const client = new QueryClient();
    const onRemoved = vi.fn();
    const active = { id: 'c1' } as ConversationListItem;

    renderHook(() => useRemovedConversationRedirect('c1', active, onRemoved), {
      wrapper: makeWrapper(client),
    });
    renderHook(() => useRemovedConversationRedirect('c1', null, onRemoved), {
      wrapper: makeWrapper(client),
    });

    expect(onRemoved).not.toHaveBeenCalled();
  });
});
