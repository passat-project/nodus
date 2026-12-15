// @vitest-environment jsdom
import { QueryClient } from '@tanstack/react-query';
import type { ChatMessage, ConversationListItem, Paginated } from '@nodus/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useAuthStore } from '../auth-store.js';
import { chatKeys } from './chat-keys.js';
import { applyReadReceipt } from './read-receipt-cache.js';
import { createReadReceiptCoalescer } from './read-receipt-coalescer.js';

const CONV = 'conv-group-1';
const ME = 'me-1';

function msg(id: string, seq: number, authorId: string): ChatMessage {
  return {
    id,
    conversationId: CONV,
    seq,
    clientMessageId: `c-${id}`,
    author: { id: authorId, displayName: authorId, avatarUrl: null },
    text: 'привет',
    replyToId: null,
    reply: null,
    threadRootId: null,
    threadRepliesCount: 0,
    reactions: [],
    attachments: [],
    editedAt: null,
    deletedAt: null,
    pinned: false,
    forwardedFrom: null,
    readAt: null,
    readBy: [],
    urgent: false,
    mentionedUserIds: [],
    linkPreview: null,
    createdAt: '2026-12-15T09:00:00Z',
  };
}

function ref(id: string): ConversationListItem['membersPreview'][number] {
  return { id, displayName: `Сотрудник ${id}`, avatarUrl: null };
}

describe('createReadReceiptCoalescer (#1569)', () => {
  afterEach(() => {
    vi.useRealTimers();
    useAuthStore.setState({ user: null });
  });

  it('объединяет пачку из 5 чужих квитанций в один вызов setQueriesData за окно 180 мс', () => {
    vi.useFakeTimers();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData<Paginated<ChatMessage>>(chatKeys.messages(CONV), {
      items: [msg('m1', 1, 'author-1'), msg('m2', 2, 'author-1')],
      nextCursor: null,
    });
    const setSpy = vi.spyOn(client, 'setQueriesData');
    const coalescer = createReadReceiptCoalescer(client, 180);

    for (let i = 1; i <= 5; i++) {
      coalescer.enqueue({
        conversationId: CONV,
        payload: {
          conversationId: CONV,
          userId: `u-${i}`,
          upToSeq: 2,
          readAt: `2026-12-15T09:0${i}:00Z`,
          threadRootId: null,
        },
        reader: ref(`u-${i}`),
        isDirect: false,
        meId: ME,
      });
    }
    // До истечения окна кэш не дёргается.
    expect(setSpy).not.toHaveBeenCalled();

    vi.advanceTimersByTime(180);
    expect(setSpy).toHaveBeenCalledTimes(1);
    const updated = client.getQueryData<Paginated<ChatMessage>>(chatKeys.messages(CONV));
    expect(updated?.items[1]?.readBy.map((r) => r.id)).toEqual(['u-1', 'u-2', 'u-3', 'u-4', 'u-5']);
    coalescer.dispose();
  });

  it('dispose отменяет отложенный таймер без записи в кэш', () => {
    vi.useFakeTimers();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData<Paginated<ChatMessage>>(chatKeys.messages(CONV), {
      items: [msg('m1', 1, 'author-1')],
      nextCursor: null,
    });
    const setSpy = vi.spyOn(client, 'setQueriesData');
    const coalescer = createReadReceiptCoalescer(client, 180);
    coalescer.enqueue({
      conversationId: CONV,
      payload: {
        conversationId: CONV,
        userId: 'u-1',
        upToSeq: 1,
        readAt: '2026-12-15T09:01:00Z',
        threadRootId: null,
      },
      reader: ref('u-1'),
      isDirect: false,
      meId: ME,
    });
    coalescer.dispose();
    vi.advanceTimersByTime(500);
    expect(setSpy).not.toHaveBeenCalled();
  });

  it('applyReadReceipt: если групповой беседы нет в кэше списка, но её сообщения открыты — инвалидирует ленту (#1569)', async () => {
    useAuthStore.setState({
      user: { id: ME, displayName: 'Я', email: 'me@nodus.by', permissions: [] },
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData<Paginated<ChatMessage>>(chatKeys.messages(CONV), {
      items: [msg('m1', 1, 'author-1')],
      nextCursor: null,
    });
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    await applyReadReceipt(client, CONV, {
      unreadCount: 0,
      upToSeq: 1,
      unread: { total: 0, mentions: 0, replies: 0, urgent: 0 },
    });

    expect(invalidate).toHaveBeenCalledWith({ queryKey: chatKeys.messages(CONV) });
  });
});
