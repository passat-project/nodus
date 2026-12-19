import { QueryClient, QueryObserver } from '@tanstack/react-query';
import type { ConversationListItem, Paginated, ReadConversationResult } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { chatKeys } from './chat-keys.js';
import { applyOwnReadEvent, applyReadReceipt } from './read-receipt-cache.js';

const CONV = '00000000-0000-4000-8000-000000000001';
const CHANNEL = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const THREAD = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const b = (normal: number) => ({ urgent: 0, important: 0, normal, quiet: 0 });
const summary = (n: number) => ({ chats: b(n), projects: b(0), total: b(n) });
const receipt = (unreadCount: number, upToSeq: number): ReadConversationResult => ({
  upToSeq,
  lastSeq: upToSeq,
  unreadCount,
  unread: b(unreadCount),
  readAt: null,
});

function row(id: string, over: Partial<ConversationListItem> = {}): ConversationListItem {
  const lastSeq = (over as { lastSeq?: number }).lastSeq ?? 20;
  return {
    id,
    type: 'project_channel',
    title: 'Канал',
    avatarUrl: null,
    myRole: 'member',
    permissions: { post: 'admins', pin: 'admins', addMembers: 'admins', deleteOthers: 'admins' },
    draft: null,
    visibility: 'open',
    description: null,
    project: null,
    task: null,
    letter: null,
    membersPreview: [],
    membersCount: 2,
    lastMessage: {
      id: `m-${id}`,
      seq: lastSeq,
      authorId: 'peer',
      authorName: 'Коллега',
      text: 'пост',
      kind: 'text',
      createdAt: '2026-10-01T10:00:00.000Z',
    },
    lastActivityAt: '2026-10-01T10:00:00.000Z',
    unreadCount: 0,
    unread: b(0),
    myLastReadSeq: 5,
    pinned: false,
    muted: false,
    snoozed: false,
    ...over,
  };
}

function clientWithList(item: ConversationListItem): QueryClient {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(chatKeys.conversations(), { items: [item], nextCursor: null });
  return client;
}

function listRow(client: QueryClient, id: string): ConversationListItem | undefined {
  return client
    .getQueryData<Paginated<ConversationListItem>>(chatKeys.conversations())
    ?.items.find((item) => item.id === id);
}

describe('applyReadReceipt / applyOwnReadEvent — треды канала и unreadSummary (#1677)', () => {
  it('квитанция треда канала не перезаписывает myLastReadSeq ленты и инвалидирует unreadSummary при нулевой дельте', async () => {
    const client = clientWithList(row(CHANNEL, { lastSeq: 5 } as Partial<ConversationListItem>));
    // В сводке уже есть красный счётчик из ответа в треде, а в списке ещё 0 (ответ в тред не патчил список).
    client.setQueryData(chatKeys.unreadSummary(), {
      chats: { urgent: 0, important: 1, normal: 0, quiet: 0 },
      projects: { urgent: 0, important: 0, normal: 0, quiet: 0 },
      total: { urgent: 0, important: 1, normal: 0, quiet: 0 },
    });
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    await applyReadReceipt(client, CHANNEL, receipt(0, 18), { threadRootId: THREAD });

    expect(listRow(client, CHANNEL)?.myLastReadSeq).toBe(5);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: chatKeys.unreadSummary() });
  });

  it('WS-событие чтения треда канала не поднимает myLastReadSeq ленты и инвалидирует unreadSummary', () => {
    const client = clientWithList(row(CHANNEL, { lastSeq: 5 } as Partial<ConversationListItem>));
    client.setQueryData(chatKeys.unreadSummary(), {
      chats: { urgent: 0, important: 1, normal: 0, quiet: 0 },
      projects: { urgent: 0, important: 0, normal: 0, quiet: 0 },
      total: { urgent: 0, important: 1, normal: 0, quiet: 0 },
    });
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    applyOwnReadEvent(client, {
      conversationId: CHANNEL,
      upToSeq: 18,
      lastSeq: 18,
      threadRootId: THREAD,
      unreadCount: 0,
      unread: b(0),
    });

    expect(listRow(client, CHANNEL)?.myLastReadSeq).toBe(5);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: chatKeys.unreadSummary() });
  });

  it('unread-summary не считается кэшем строк беседы при отмене/перезапросе', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const summaryFn = vi.fn(() => new Promise(() => undefined));
    client.setQueryData(chatKeys.unreadSummary(), summary(3));
    client.setQueryData(chatKeys.conversations(), {
      items: [row(CONV, { unreadCount: 3, unread: b(3) })],
      nextCursor: null,
    });
    const observer = new QueryObserver(client, {
      queryKey: chatKeys.unreadSummary(),
      queryFn: summaryFn,
    });
    const unsubscribe = observer.subscribe(() => undefined);

    await applyReadReceipt(client, CONV, receipt(0, 20));
    expect(summaryFn).toHaveBeenCalledTimes(1);
    unsubscribe();
  });
});
