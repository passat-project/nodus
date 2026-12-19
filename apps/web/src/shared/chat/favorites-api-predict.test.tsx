// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { ChatMessage, ConversationListItem, FavoriteCard } from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';
import { chatKeys } from './chat-keys.js';
import { favoriteKeys, useAddFavorites } from './favorites-api.js';

/**
 * Прогноз `conversationTitle` при оптимистичном добавлении в «Избранное» (#1678):
 * у `direct` берётся имя собеседника из `membersPreview`, у `task`/`letter` — `null`.
 */
describe('useAddFavorites predictCard (#1678)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    useAuthStore.setState({ user: null });
  });

  function makeWrapper(client: QueryClient) {
    return function Wrapper({ children }: { children: ReactNode }) {
      return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    };
  }

  function seedCache(client: QueryClient, conversation: ConversationListItem, msgId: string) {
    const message = {
      id: msgId,
      conversationId: conversation.id,
      threadRootId: null,
      author: { id: 'peer-1', displayName: 'Смирнова Анна Петровна', avatarUrl: null },
      text: 'Привет',
      attachments: [],
      editedAt: null,
      deletedAt: null,
      urgent: false,
      createdAt: '2026-12-19T10:00:00.000Z',
    } as unknown as ChatMessage;
    client.setQueryData(chatKeys.conversations(), { items: [conversation], nextCursor: null });
    client.setQueryData(chatKeys.messages(conversation.id), { items: [message], nextCursor: null });
  }

  it('для direct-беседы с title = null подставляет имя собеседника до ответа сервера', async () => {
    useAuthStore.setState({ user: { id: 'me-1' } as never });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    seedCache(
      client,
      {
        id: 'dm-1',
        type: 'direct',
        title: null,
        membersPreview: [{ id: 'peer-1', displayName: 'Смирнова Анна Петровна', avatarUrl: null }],
      } as unknown as ConversationListItem,
      'msg-dm',
    );
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise<Response>(() => undefined)));

    const { result } = renderHook(() => useAddFavorites(), { wrapper: makeWrapper(client) });
    await act(async () => {
      result.current.mutate(['msg-dm']);
    });

    const list = client.getQueryData<{ pages: { items: FavoriteCard[] }[] }>(favoriteKeys.list());
    expect(list?.pages[0]?.items[0]?.conversationTitle).toBe('Смирнова Анна Петровна');
  });

  it('для task-беседы оставляет conversationTitle = null по контракту FavoriteCard', async () => {
    useAuthStore.setState({ user: { id: 'me-1' } as never });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    seedCache(
      client,
      {
        id: 'task-conv-1',
        type: 'task',
        title: 'Задача',
        membersPreview: [],
      } as unknown as ConversationListItem,
      'msg-task',
    );
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise<Response>(() => undefined)));

    const { result } = renderHook(() => useAddFavorites(), { wrapper: makeWrapper(client) });
    await act(async () => {
      result.current.mutate(['msg-task']);
    });

    const list = client.getQueryData<{ pages: { items: FavoriteCard[] }[] }>(favoriteKeys.list());
    expect(list?.pages[0]?.items[0]?.conversationTitle).toBeNull();
  });
});
