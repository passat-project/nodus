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
    const messagesWrites = setSpy.mock.calls.filter(
      ([filter]) => JSON.stringify(filter.queryKey) === JSON.stringify(chatKeys.messages(CONV)),
    );
    expect(messagesWrites).toHaveLength(1);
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
      lastSeq: 1,
      unread: { urgent: 0, important: 0, normal: 0, quiet: 0 },
    });

    expect(invalidate).toHaveBeenCalledWith({ queryKey: chatKeys.messages(CONV) });
  });

  it('сохраняет двойную галку в списке бесед, когда за upToSeq=10 в том же окне приходит upToSeq=5 (#1569)', () => {
    vi.useFakeTimers();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const lastOwn = msg('m10', 10, ME);
    client.setQueryData<Paginated<ChatMessage>>(chatKeys.messages(CONV), {
      items: [msg('m5', 5, 'other'), lastOwn],
      nextCursor: null,
    });
    client.setQueryData<Paginated<ConversationListItem>>(chatKeys.conversations(), {
      items: [
        {
          id: CONV,
          type: 'group',
          title: 'Общий',
          avatarUrl: null,
          lastMessage: lastOwn,
          lastSeq: 10,
          myLastReadSeq: 10,
          unreadCount: 0,
          unread: { urgent: 0, important: 0, normal: 0, quiet: 0 },
          membersCount: 3,
          membersPreview: [ref('u-a'), ref('u-b')],
          muted: false,
          pinned: false,
          archived: false,
          snoozed: false,
          following: true,
          myRole: 'member',
          readOnly: false,
          permissions: {
            canWrite: true,
            canPin: false,
            canManageMembers: false,
            canEditSettings: false,
            canDeleteOthers: false,
          },
          createdAt: '2026-12-15T08:00:00Z',
          updatedAt: '2026-12-15T09:00:00Z',
        } as unknown as ConversationListItem,
      ],
      nextCursor: null,
    });
    const coalescer = createReadReceiptCoalescer(client, 180);

    // Коллега A прочитал до 10-го (наше последнее сообщение), следом коллега B — только до 5-го.
    coalescer.enqueue({
      conversationId: CONV,
      payload: {
        conversationId: CONV,
        userId: 'u-a',
        upToSeq: 10,
        readAt: '2026-12-15T09:01:00Z',
        threadRootId: null,
      },
      reader: ref('u-a'),
      isDirect: false,
      meId: ME,
    });
    coalescer.enqueue({
      conversationId: CONV,
      payload: {
        conversationId: CONV,
        userId: 'u-b',
        upToSeq: 5,
        readAt: '2026-12-15T09:02:00Z',
        threadRootId: null,
      },
      reader: ref('u-b'),
      isDirect: false,
      meId: ME,
    });

    vi.advanceTimersByTime(180);
    const list = client.getQueryData<Paginated<ConversationListItem>>(chatKeys.conversations());
    expect(list?.items[0]?.lastMessage?.readAt).toBe('2026-12-15T09:01:00Z');
    coalescer.dispose();
  });

  it('pruneUser убирает буферизованные квитанции исключённого участника до flush (#1569)', () => {
    vi.useFakeTimers();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData<Paginated<ChatMessage>>(chatKeys.messages(CONV), {
      items: [msg('m1', 1, 'author-1')],
      nextCursor: null,
    });
    const coalescer = createReadReceiptCoalescer(client, 180);
    coalescer.enqueue({
      conversationId: CONV,
      payload: {
        conversationId: CONV,
        userId: 'kicked-1',
        upToSeq: 1,
        readAt: '2026-12-15T09:01:00Z',
        threadRootId: null,
      },
      reader: ref('kicked-1'),
      isDirect: false,
      meId: ME,
    });
    coalescer.enqueue({
      conversationId: CONV,
      payload: {
        conversationId: CONV,
        userId: 'stay-1',
        upToSeq: 1,
        readAt: '2026-12-15T09:02:00Z',
        threadRootId: null,
      },
      reader: ref('stay-1'),
      isDirect: false,
      meId: ME,
    });

    coalescer.pruneUser(CONV, 'kicked-1');
    vi.advanceTimersByTime(180);
    const updated = client.getQueryData<Paginated<ChatMessage>>(chatKeys.messages(CONV));
    expect(updated?.items[0]?.readBy.map((r) => r.id)).toEqual(['stay-1']);
    coalescer.dispose();
  });
});
