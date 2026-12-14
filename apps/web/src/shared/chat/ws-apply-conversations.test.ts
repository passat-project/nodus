import { QueryClient } from '@tanstack/react-query';
import type { ChatMessage, ConversationListItem } from '@nodus/contracts';
import { describe, expect, it } from 'vitest';

import { chatKeys } from './chat-keys.js';
import {
  classifyUnreadBucket,
  patchConversationLastMessage,
  patchConversationReadAt,
  readerRefFromCache,
} from './ws-apply-conversations.js';

describe('classifyUnreadBucket (#1431)', () => {
  const meId = 'user-me';
  const baseMsg = {
    urgent: false,
    kind: 'text' as const,
    mentionedUserIds: [] as string[],
    replyToId: null as string | null,
    reply: null as { author: { id: string } | null } | null,
  };

  it('классифицирует срочные, личку, упоминания, ответы, системные, mute и following=false по правилам сервера', () => {
    // Urgent пробивает mute и following=false.
    expect(
      classifyUnreadBucket(
        { type: 'group', muted: true, following: false },
        { ...baseMsg, urgent: true } as never,
        meId,
      ),
    ).toBe('urgent');

    // Личка (не muted) -> important.
    expect(
      classifyUnreadBucket(
        { type: 'direct', muted: false, following: true },
        baseMsg as never,
        meId,
      ),
    ).toBe('important');

    // @упоминание в группе с following=false -> important.
    expect(
      classifyUnreadBucket(
        { type: 'group', muted: false, following: false },
        { ...baseMsg, mentionedUserIds: [meId] } as never,
        meId,
      ),
    ).toBe('important');

    // Ответ на моё сообщение -> important.
    expect(
      classifyUnreadBucket(
        { type: 'group', muted: false, following: false },
        { ...baseMsg, replyToId: 'm1', reply: { author: { id: meId } } } as never,
        meId,
      ),
    ).toBe('important');

    // Ответ с неизвестным автором оригинала -> null (нужен рефетч списка).
    expect(
      classifyUnreadBucket(
        { type: 'group', muted: false, following: true },
        { ...baseMsg, replyToId: 'm1', reply: { author: null } } as never,
        meId,
      ),
    ).toBeNull();

    // Системное сообщение (не text/poll) -> quiet.
    expect(
      classifyUnreadBucket(
        { type: 'group', muted: false, following: true },
        { ...baseMsg, kind: 'task_transition' } as never,
        meId,
      ),
    ).toBe('quiet');

    // Замьюченная беседа -> quiet.
    expect(
      classifyUnreadBucket(
        { type: 'direct', muted: true, following: true },
        baseMsg as never,
        meId,
      ),
    ).toBe('quiet');

    // Обычное сообщение в группе с following=false -> none.
    expect(
      classifyUnreadBucket(
        { type: 'group', muted: false, following: false },
        baseMsg as never,
        meId,
      ),
    ).toBe('none');

    // Обычное сообщение в группе с following=true -> normal.
    expect(
      classifyUnreadBucket(
        { type: 'group', muted: false, following: true },
        baseMsg as never,
        meId,
      ),
    ).toBe('normal');
  });

  it('updateConversationCaches и readerRefFromCache корректно разворачивают обёртку byProjectNode ({ conversation, node }) без TypeError (#1511)', () => {
    const client = new QueryClient();
    const convId = 'conv-node-1';
    const projId = 'proj-1';
    const nodeId = 'node-1';
    const author = { id: 'user-other', fullName: 'Иван', avatarUrl: null, shortName: 'Иван' };
    const me = { id: 'user-me', fullName: 'Я', avatarUrl: null, shortName: 'Я' };
    const initialMsg = {
      id: 'm-1',
      seq: 1,
      text: 'Первое',
      kind: 'text',
      urgent: false,
      threadRootId: null,
      author: me,
      createdAt: '2026-12-14T10:00:00Z',
      deletedAt: null,
      editedAt: null,
      readAt: null,
      mentionedUserIds: [],
      replyToId: null,
      reply: null,
    } as unknown as ChatMessage;
    const nodeConv = {
      id: convId,
      type: 'project_node',
      muted: false,
      snoozed: false,
      following: true,
      myLastReadSeq: 1,
      unreadCount: 0,
      unread: { urgent: 0, important: 0, normal: 0, quiet: 0 },
      lastActivityAt: '2026-12-14T10:00:00Z',
      lastMessage: initialMsg,
      membersPreview: [me, author],
    } as unknown as ConversationListItem;
    client.setQueryData(chatKeys.byProjectNode(projId, nodeId), {
      conversation: nodeConv,
      node: { id: nodeId, name: 'АР' },
    });

    // 1. Поиск автора в обёртке byProjectNode не падает и находит участника.
    expect(readerRefFromCache(client, convId, 'user-other')?.id).toBe('user-other');

    // 2. Чужое прочтение обновляет readAt внутри обёртки, сохраняя node.
    patchConversationReadAt(
      client,
      { conversationId: convId, upToSeq: 1, readAt: '2026-12-14T10:01:00Z' },
      'user-me',
    );
    const afterRead = client.getQueryData<{
      conversation: ConversationListItem;
      node: { id: string };
    }>(chatKeys.byProjectNode(projId, nodeId));
    expect(afterRead?.node.id).toBe(nodeId);
    expect(afterRead?.conversation.lastMessage?.readAt).toBe('2026-12-14T10:01:00Z');

    // 3. Входящее сообщение обновляет lastMessage и unread внутри обёртки byProjectNode.
    const nextMsg = {
      ...initialMsg,
      id: 'm-2',
      seq: 2,
      text: 'Новое',
      author,
      createdAt: '2026-12-14T10:02:00Z',
    } as unknown as ChatMessage;
    expect(patchConversationLastMessage(client, convId, nextMsg, 'user-me')).toBe(true);
    const afterSent = client.getQueryData<{
      conversation: ConversationListItem;
      node: { id: string };
    }>(chatKeys.byProjectNode(projId, nodeId));
    expect(afterSent?.node.id).toBe(nodeId);
    expect(afterSent?.conversation.lastMessage?.seq).toBe(2);
    expect(afterSent?.conversation.unreadCount).toBe(1);
  });
});
