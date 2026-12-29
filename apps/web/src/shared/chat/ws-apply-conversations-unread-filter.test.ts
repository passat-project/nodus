import { QueryClient } from '@tanstack/react-query';
import type { ChatMessage, ConversationListItem } from '@nodus/contracts';
import { describe, expect, it } from 'vitest';

import { chatKeys } from './chat-keys.js';
import { patchConversationLastMessage } from './ws-apply-conversations.js';

describe('входящее сообщение и кэш «Новые» (#2000)', () => {
  it('входящее в прочитанную беседу сразу попадает в кэш «Новые» и локальную сводку', () => {
    const client = new QueryClient();
    const convId = 'conv-unread-filter';
    const me = { id: 'user-me', displayName: 'Я', avatarUrl: null };
    const peer = { id: 'user-peer', displayName: 'Иванов Иван', avatarUrl: null };
    const empty = { urgent: 0, important: 0, normal: 0, quiet: 0 };
    const first = {
      id: 'm-1',
      conversationId: convId,
      seq: 1,
      text: 'Старое',
      kind: 'text',
      threadRootId: null,
      author: peer,
      createdAt: '2026-12-10T10:00:00Z',
      deletedAt: null,
      editedAt: null,
      readAt: null,
      mentionedUserIds: [],
      replyToId: null,
      reply: null,
    } as unknown as ChatMessage;
    const row = {
      id: convId,
      type: 'group',
      muted: false,
      snoozed: false,
      following: true,
      myLastReadSeq: 1,
      unreadCount: 0,
      unread: { ...empty },
      lastActivityAt: '2026-12-10T10:00:00Z',
      lastMessage: first,
      membersPreview: [me, peer],
    } as unknown as ConversationListItem;
    client.setQueryData(chatKeys.conversations(), { items: [row], nextCursor: null });
    const unreadKey = chatKeys.scoped('chats', undefined, false, true);
    client.setQueryData(unreadKey, {
      pages: [{ items: [], nextCursor: null }],
      pageParams: [null],
    });
    client.setQueryData(chatKeys.unreadSummary(), {
      chats: { ...empty },
      projects: { ...empty },
      total: { ...empty },
    });

    const incoming = {
      ...first,
      id: 'm-2',
      seq: 2,
      text: 'Новое',
      author: peer,
      createdAt: '2026-12-10T10:05:00Z',
    } as unknown as ChatMessage;
    expect(patchConversationLastMessage(client, convId, incoming, 'user-me')).toBe(true);

    const filtered = client.getQueryData<{
      pages: Array<{ items: ConversationListItem[] }>;
    }>(unreadKey);
    expect(filtered?.pages[0]?.items).toHaveLength(1);
    expect(filtered?.pages[0]?.items[0]).toMatchObject({
      id: convId,
      unreadCount: 1,
      unread: { ...empty, normal: 1 },
    });
    expect(client.getQueryData(chatKeys.unreadSummary())).toMatchObject({
      chats: { ...empty, normal: 1 },
      projects: { ...empty },
      total: { ...empty, normal: 1 },
    });
    expect(
      client.getQueryData<{ items: ConversationListItem[] }>(chatKeys.conversations())?.items[0]
        ?.unreadCount,
    ).toBe(1);
  });
});
