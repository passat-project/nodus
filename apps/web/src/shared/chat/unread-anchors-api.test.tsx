// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, type InfiniteData } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationListItem, ConversationUnreadAnchors, Paginated } from '@nodus/contracts';

import { api } from '../api-client.js';
import { chatKeys } from './chat-keys.js';
import {
  patchConversationUnreadAnchorsCount,
  useMarkMentionsRead,
  useMarkReactionsRead,
  useUnreadAnchors,
} from './unread-anchors-api.js';

vi.mock('../api-client.js', () => ({
  api: vi.fn(),
}));

const CONV = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const MSG1 = '33333333-3333-4333-8333-333333333333';
const MSG2 = '44444444-4444-4444-8444-444444444444';
const ROOT = '55555555-5555-4555-8555-555555555555';

function makeConv(id: string, reactions = 2, mentions = 1): ConversationListItem {
  return {
    id,
    type: 'group',
    title: 'Тест',
    unreadCount: 1,
    unread: { urgent: 0, important: 1, normal: 0, quiet: 0 },
    unreadReactionsCount: reactions,
    unreadMentionsCount: mentions,
    myLastReadSeq: 1,
    pinned: false,
    muted: false,
    snoozed: false,
    membersPreview: [],
    membersCount: 2,
    lastMessage: null,
    lastActivityAt: null,
    task: null,
    letter: null,
    project: null,
    description: null,
    visibility: null,
    permissions: null,
    avatarUrl: null,
    myRole: 'member',
    draft: null,
  } as unknown as ConversationListItem;
}

function makeWrapper(qc: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  };
}

afterEach(cleanup);
beforeEach(() => vi.clearAllMocks());

describe('unread-anchors-api (#1845)', () => {
  it('patchConversationUnreadAnchorsCount обновляет Paginated, InfiniteData и одиночную беседу', () => {
    const qc = new QueryClient();
    const convA = makeConv(CONV, 3, 2);
    const convB = makeConv(OTHER, 1, 1);

    qc.setQueryData<Paginated<ConversationListItem>>(chatKeys.conversations(), {
      items: [convA, convB],
      nextCursor: null,
    });
    qc.setQueryData<InfiniteData<Paginated<ConversationListItem>>>(chatKeys.scoped('chats'), {
      pages: [{ items: [convA, convB], nextCursor: null }],
      pageParams: [null],
    });
    qc.setQueryData<ConversationListItem>(chatKeys.conversation(CONV), convA);
    qc.setQueryData<ConversationListItem>(chatKeys.byTask('task-1'), convA);
    qc.setQueryData<InfiniteData<Paginated<ConversationListItem>>>(
      chatKeys.projectConversations('proj-1', 'task'),
      {
        pages: [{ items: [convA, convB], nextCursor: null }],
        pageParams: [null],
      },
    );

    patchConversationUnreadAnchorsCount(qc, CONV, {
      unreadReactionsCount: 0,
      unreadMentionsCount: 0,
    });

    const list = qc.getQueryData<Paginated<ConversationListItem>>(chatKeys.conversations());
    expect(list?.items[0]?.unreadReactionsCount).toBe(0);
    expect(list?.items[0]?.unreadMentionsCount).toBe(0);
    expect(list?.items[1]?.unreadReactionsCount).toBe(1);

    const scoped = qc.getQueryData<InfiniteData<Paginated<ConversationListItem>>>(
      chatKeys.scoped('chats'),
    );
    expect(scoped?.pages[0]?.items[0]?.unreadReactionsCount).toBe(0);

    const projTasks = qc.getQueryData<InfiniteData<Paginated<ConversationListItem>>>(
      chatKeys.projectConversations('proj-1', 'task'),
    );
    expect(projTasks?.pages[0]?.items[0]?.unreadReactionsCount).toBe(0);
    expect(
      qc.getQueryData<ConversationListItem>(chatKeys.byTask('task-1'))?.unreadReactionsCount,
    ).toBe(0);

    const single = qc.getQueryData<ConversationListItem>(chatKeys.conversation(CONV));
    expect(single?.unreadMentionsCount).toBe(0);

    // Повторный патч теми же значениями — no-op без замены ссылок.
    patchConversationUnreadAnchorsCount(qc, CONV, {
      unreadReactionsCount: 0,
      unreadMentionsCount: 0,
    });
    expect(qc.getQueryData(chatKeys.conversation(CONV))).toBe(single);
  });

  it('useUnreadAnchors запрашивает /unread-anchors при enabled=true', async () => {
    const qc = new QueryClient();
    const payload: ConversationUnreadAnchors = {
      mentions: [{ messageId: MSG1, seq: 2, threadRootId: null }],
      reactions: [{ messageId: MSG2, seq: 3, threadRootId: null, count: 2 }],
      unreadMentionsCount: 1,
      unreadReactionsCount: 2,
    };
    vi.mocked(api).mockResolvedValueOnce(payload);

    const { result } = renderHook(() => useUnreadAnchors(CONV, true), {
      wrapper: makeWrapper(qc),
    });
    await waitFor(() => expect(result.current.data).toEqual(payload));
    expect(api).toHaveBeenCalledWith(`/chat/conversations/${CONV}/unread-anchors`);
  });

  it('useMarkReactionsRead оптимистично гасит messageIds/all/threadRootId и откатывает при ошибке', async () => {
    const qc = new QueryClient();
    const initial: ConversationUnreadAnchors = {
      mentions: [],
      reactions: [
        { messageId: MSG1, seq: 2, threadRootId: null, count: 2 },
        { messageId: MSG2, seq: 3, threadRootId: ROOT, count: 1 },
      ],
      unreadMentionsCount: 0,
      unreadReactionsCount: 3,
    };
    qc.setQueryData(chatKeys.unreadAnchors(CONV), initial);
    qc.setQueryData(chatKeys.conversation(CONV), makeConv(CONV, 3, 0));

    // Успешный сброс по messageIds
    vi.mocked(api).mockResolvedValueOnce({ clearedCount: 2, unreadReactionsCount: 1 });
    const { result } = renderHook(() => useMarkReactionsRead(CONV), {
      wrapper: makeWrapper(qc),
    });
    await act(async () => {
      await result.current.mutateAsync({ messageIds: [MSG1] });
    });
    expect(
      qc.getQueryData<ConversationListItem>(chatKeys.conversation(CONV))?.unreadReactionsCount,
    ).toBe(1);

    // Ошибка при сбросе по threadRootId → откат кэша
    qc.setQueryData(chatKeys.unreadAnchors(CONV), initial);
    qc.setQueryData(chatKeys.conversation(CONV), makeConv(CONV, 3, 0));
    vi.mocked(api).mockRejectedValueOnce(new Error('network'));
    await act(async () => {
      await result.current.mutateAsync({ all: true, threadRootId: ROOT }).catch(() => undefined);
    });
    expect(
      qc.getQueryData<ConversationUnreadAnchors>(chatKeys.unreadAnchors(CONV))
        ?.unreadReactionsCount,
    ).toBe(3);

    // Успешный полный сброс all=true
    vi.mocked(api).mockResolvedValueOnce({ clearedCount: 3, unreadReactionsCount: 0 });
    await act(async () => {
      await result.current.mutateAsync({ all: true });
    });
    expect(
      qc.getQueryData<ConversationListItem>(chatKeys.conversation(CONV))?.unreadReactionsCount,
    ).toBe(0);
  });

  it('useMarkMentionsRead оптимистично обнуляет упоминания и откатывает при ошибке', async () => {
    const qc = new QueryClient();
    const initial: ConversationUnreadAnchors = {
      mentions: [{ messageId: MSG1, seq: 5, threadRootId: null }],
      reactions: [],
      unreadMentionsCount: 1,
      unreadReactionsCount: 0,
    };
    qc.setQueryData(chatKeys.unreadAnchors(CONV), initial);
    qc.setQueryData(chatKeys.conversation(CONV), makeConv(CONV, 0, 1));

    vi.mocked(api).mockRejectedValueOnce(new Error('fail'));
    const { result } = renderHook(() => useMarkMentionsRead(CONV), {
      wrapper: makeWrapper(qc),
    });
    await act(async () => {
      await result.current.mutateAsync({}).catch(() => undefined);
    });
    expect(
      qc.getQueryData<ConversationUnreadAnchors>(chatKeys.unreadAnchors(CONV))?.unreadMentionsCount,
    ).toBe(1);

    vi.mocked(api).mockResolvedValueOnce({ unreadMentionsCount: 0 });
    await act(async () => {
      await result.current.mutateAsync({});
    });
    expect(
      qc.getQueryData<ConversationListItem>(chatKeys.conversation(CONV))?.unreadMentionsCount,
    ).toBe(0);
  });
});
