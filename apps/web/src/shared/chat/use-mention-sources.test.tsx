// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ChatMessage, ConversationMember, Paginated } from '@nodus/contracts';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { chatKeys } from './chat-keys.js';
import {
  threadRootIdFromScope,
  useAllConversationMemberRefs,
  useCachedThreadMentionAuthors,
} from './use-mention-sources.js';

const apiMock = vi.fn();

vi.mock('../api-client.js', () => ({
  api: (...args: unknown[]) => apiMock(...args),
}));

const CONV = '11111111-1111-4111-8111-111111111111';
const ROOT = '22222222-2222-4222-8222-222222222222';
const U1 = '33333333-3333-4333-8333-333333333333';
const U2 = '44444444-4444-4444-8444-444444444444';

function makeMember(id: string, displayName: string): ConversationMember {
  return {
    user: { id, displayName, avatarUrl: null },
    role: 'member',
    joinedAt: '2026-12-01T10:00:00.000Z',
  };
}

function makeWrapper(client: QueryClient) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

describe('use-mention-sources (#1753)', () => {
  beforeEach(() => {
    apiMock.mockReset();
  });

  it('threadRootIdFromScope извлекает rootId только из scope треда', () => {
    expect(threadRootIdFromScope(`thread:${ROOT}`)).toBe(ROOT);
    expect(threadRootIdFromScope('thread:')).toBeNull();
    expect(threadRootIdFromScope(`conv:${CONV}`)).toBeNull();
    expect(threadRootIdFromScope(undefined)).toBeNull();
  });

  it('useAllConversationMemberRefs догружает все страницы и дедуплицирует участников', async () => {
    const page1: Paginated<ConversationMember> = {
      items: [makeMember(U1, 'Анна Первая')],
      nextCursor: 'cursor-page-2',
    };
    const page2: Paginated<ConversationMember> = {
      items: [makeMember(U1, 'Анна Первая'), makeMember(U2, 'Гребенщикова Анна')],
      nextCursor: null,
    };
    apiMock.mockResolvedValueOnce(page1).mockResolvedValueOnce(page2);

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useAllConversationMemberRefs(CONV), {
      wrapper: makeWrapper(client),
    });

    await waitFor(() => {
      expect(result.current.membersSettled).toBe(true);
    });
    expect(apiMock).toHaveBeenCalledTimes(2);
    expect(result.current.memberRefs.map((u) => u.id)).toEqual([U1, U2]);
  });

  it('useCachedThreadMentionAuthors реактивно читает авторов из chatKeys.thread', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useCachedThreadMentionAuthors(CONV, ROOT), {
      wrapper: makeWrapper(client),
    });
    expect(result.current).toEqual([]);

    client.setQueryData(chatKeys.thread(CONV, ROOT), {
      items: [
        {
          id: ROOT,
          author: { id: U2, displayName: 'Гребенщикова Анна', avatarUrl: null },
          kind: 'text',
          deletedAt: null,
        } as ChatMessage,
      ],
      nextCursor: null,
    });

    await waitFor(() => {
      expect(result.current.map((u) => u.id)).toEqual([U2]);
    });
  });

  it('useAllConversationMemberRefs останавливается при ошибке 2-й страницы и не зацикливает запросы (#1753)', async () => {
    const page1: Paginated<ConversationMember> = {
      items: [makeMember(U1, 'Анна Первая')],
      nextCursor: 'cursor-page-2',
    };
    apiMock.mockResolvedValueOnce(page1).mockRejectedValueOnce(new Error('network error'));

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useAllConversationMemberRefs(CONV), {
      wrapper: makeWrapper(client),
    });

    await waitFor(() => {
      expect(result.current.membersSettled).toBe(true);
    });
    // Даём циклу эффектов шанс перезапуститься при баге — вызовов должно остаться ровно 2.
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(apiMock).toHaveBeenCalledTimes(2);
    expect(result.current.memberRefs.map((u) => u.id)).toEqual([U1]);
  });

  it('useAllConversationMemberRefs при enabled=false не делает запросов (#1753)', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useAllConversationMemberRefs(CONV, false), {
      wrapper: makeWrapper(client),
    });
    expect(apiMock).not.toHaveBeenCalled();
    expect(result.current.membersSettled).toBe(true);
  });
});
