import { QueryClient } from '@tanstack/react-query';
import type { ChatMessage, ConversationListItem } from '@nodus/contracts';
import { describe, expect, it } from 'vitest';

import { chatKeys } from './chat-keys.js';
import { patchConversationLastMessage } from './ws-apply-conversations.js';

describe('patchConversationLastMessage — «Посмотреть позже» (#1960)', () => {
  it('snoozed-беседа не подавляет счётчик входящего сообщения', () => {
    const client = new QueryClient();
    const convId = 'conv-snoozed';
    const peer = { id: 'user-peer', displayName: 'Иванов Иван', avatarUrl: null };
    const base = {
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
      snoozed: true,
      following: true,
      myLastReadSeq: 1,
      unreadCount: 0,
      unread: { urgent: 0, important: 0, normal: 0, quiet: 0 },
      lastActivityAt: '2026-12-10T10:00:00Z',
      lastMessage: base,
      membersPreview: [],
    } as unknown as ConversationListItem;
    client.setQueryData(chatKeys.conversations(), { items: [row], nextCursor: null });

    const incoming = {
      ...base,
      id: 'm-2',
      seq: 2,
      text: 'Новое',
      createdAt: '2026-12-10T10:05:00Z',
    } as unknown as ChatMessage;
    expect(patchConversationLastMessage(client, convId, incoming, 'user-me')).toBe(true);
    expect(
      client.getQueryData<{ items: ConversationListItem[] }>(chatKeys.conversations())?.items[0],
    ).toMatchObject({ unreadCount: 1, unread: { urgent: 0, important: 0, normal: 1, quiet: 0 } });
  });
});
