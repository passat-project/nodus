// @vitest-environment jsdom
import { QueryClient } from '@tanstack/react-query';
import type {
  ChatUnreadSummary,
  ConversationListItem,
  ReadConversationResult,
  UnreadBuckets,
} from '@nodus/contracts';
import { describe, expect, it } from 'vitest';

import { chatKeys } from './chat-keys.js';
import { applyOwnReadEvent, applyReadReceipt } from './read-receipt-cache.js';

const CONV = '00000000-0000-4000-8000-0000000000c1';

const b = (normal: number): UnreadBuckets => ({ urgent: 0, important: 0, normal, quiet: 0 });

const summary = (chats = 0): ChatUnreadSummary => ({
  chats: b(chats),
  projects: b(0),
  total: b(chats),
});

const row = (id: string, unreadCount: number): ConversationListItem =>
  ({
    id,
    type: 'direct',
    project: null,
    unreadCount,
    unread: b(unreadCount),
    myLastReadSeq: 10,
    snoozed: false,
    lastMessage: { seq: 20 },
  }) as ConversationListItem;

const receipt = (unreadCount: number, upToSeq: number): ReadConversationResult => ({
  upToSeq,
  lastSeq: 20,
  unreadCount,
  unread: b(unreadCount),
});

function clientWithUnreadRow(unreadCount: number) {
  const client = new QueryClient();
  client.setQueryData(chatKeys.scoped('chats', undefined, false, true), {
    pages: [{ items: [row(CONV, unreadCount)], nextCursor: null }],
    pageParams: [null],
  });
  client.setQueryData(chatKeys.unreadSummary(), summary(unreadCount));
  return client;
}

describe('кэш фильтра «Новые» при прочтении (#2000)', () => {
  it('прочтение до нуля сразу убирает беседу из кэша «Новые»', async () => {
    const client = clientWithUnreadRow(1);
    const unreadKey = chatKeys.scoped('chats', undefined, false, true);

    await applyReadReceipt(client, CONV, receipt(0, 20));

    const filtered = client.getQueryData<{ pages: Array<{ items: ConversationListItem[] }> }>(
      unreadKey,
    );
    expect(filtered?.pages[0]?.items).toEqual([]);
    expect(client.getQueryData(chatKeys.unreadSummary())).toEqual(summary(0));
  });

  it('частичное прочтение оставляет беседу в «Новые»', async () => {
    const client = clientWithUnreadRow(2);
    const unreadKey = chatKeys.scoped('chats', undefined, false, true);

    await applyReadReceipt(client, CONV, receipt(1, 16));

    const filtered = client.getQueryData<{ pages: Array<{ items: ConversationListItem[] }> }>(
      unreadKey,
    );
    expect(filtered?.pages[0]?.items).toHaveLength(1);
    expect(filtered?.pages[0]?.items[0]).toMatchObject({ unreadCount: 1, unread: b(1) });
  });

  it('прочтение на другом устройстве до нуля убирает беседу из кэша «Новые»', () => {
    const client = clientWithUnreadRow(1);
    const unreadKey = chatKeys.scoped('chats', undefined, false, true);

    applyOwnReadEvent(client, {
      conversationId: CONV,
      upToSeq: 20,
      unreadCount: 0,
      unread: b(0),
    });

    const filtered = client.getQueryData<{ pages: Array<{ items: ConversationListItem[] }> }>(
      unreadKey,
    );
    expect(filtered?.pages[0]?.items).toEqual([]);
  });
});
