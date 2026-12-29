import { QueryClient } from '@tanstack/react-query';
import type { ChatMessage, ConversationListItem } from '@nodus/contracts';
import { describe, expect, it } from 'vitest';

import { chatKeys } from './chat-keys.js';
import { markThreadUnwatched, resetDeletedMessagesState } from './deleted-messages-state.js';
import {
  classifyUnreadBucket,
  mergeStaleConversationRow,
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

  it('поднимает канал в списке при своём и наблюдаемом ответе в треде, а чужой ненаблюдаемый игнорирует (#1955)', () => {
    const client = new QueryClient();
    const convId = 'chan-1';
    const me = { id: 'user-me', displayName: 'Я', avatarUrl: null };
    const peer = { id: 'user-peer', displayName: 'Иванов Иван', avatarUrl: null };
    const rootPost = {
      id: 'post-1',
      conversationId: convId,
      seq: 1,
      text: 'Старый пост',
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
    const channelConv = {
      id: convId,
      type: 'project_channel',
      muted: false,
      snoozed: false,
      following: true,
      myLastReadSeq: 1,
      unreadCount: 0,
      unread: { urgent: 0, important: 0, normal: 0, quiet: 0 },
      lastActivityAt: '2026-12-10T10:00:00Z',
      lastMessage: rootPost,
      membersPreview: [me, peer],
    } as unknown as ConversationListItem;
    client.setQueryData(chatKeys.conversations(), { items: [channelConv], nextCursor: null });

    // Чужой ответ в ненаблюдаемом треде не трогает список.
    const foreignUnwatched = {
      ...rootPost,
      id: 'reply-unwatched',
      seq: 2,
      threadRootId: 'post-1',
      text: 'Чужой спор',
      author: peer,
      createdAt: '2026-12-28T09:00:00Z',
    } as unknown as ChatMessage;
    expect(patchConversationLastMessage(client, convId, foreignUnwatched, 'user-me')).toBe(false);
    expect(
      client.getQueryData<{ items: ConversationListItem[] }>(chatKeys.conversations())?.items[0]
        ?.lastActivityAt,
    ).toBe('2026-12-10T10:00:00Z');

    // Свой ответ в треде сразу обновляет lastMessage и lastActivityAt.
    const myReply = {
      ...rootPost,
      id: 'reply-mine',
      seq: 3,
      threadRootId: 'post-1',
      text: 'Мой ответ в треде',
      author: me,
      createdAt: '2026-12-28T11:00:00Z',
    } as unknown as ChatMessage;
    expect(patchConversationLastMessage(client, convId, myReply, 'user-me')).toBe(true);
    const afterOwn = client.getQueryData<{ items: ConversationListItem[] }>(
      chatKeys.conversations(),
    )?.items[0];
    expect(afterOwn?.lastMessage?.id).toBe('reply-mine');
    expect(afterOwn?.lastActivityAt).toBe('2026-12-28T11:00:00Z');

    // Квитанция прочтения из того же треда обновляет галку своего ответа треда, а из ленты — нет.
    patchConversationReadAt(
      client,
      { conversationId: convId, upToSeq: 3, readAt: '2026-12-28T11:01:00Z', threadRootId: null },
      'user-me',
    );
    expect(
      client.getQueryData<{ items: ConversationListItem[] }>(chatKeys.conversations())?.items[0]
        ?.lastMessage?.readAt,
    ).toBeNull();
    patchConversationReadAt(
      client,
      {
        conversationId: convId,
        upToSeq: 3,
        readAt: '2026-12-28T11:02:00Z',
        threadRootId: 'post-1',
      },
      'user-me',
    );
    expect(
      client.getQueryData<{ items: ConversationListItem[] }>(chatKeys.conversations())?.items[0]
        ?.lastMessage?.readAt,
    ).toBe('2026-12-28T11:02:00Z');

    // Чужой ответ в подтверждённо наблюдаемом треде обновляет lastMessage и unreadCount.
    const watchedReply = {
      ...rootPost,
      id: 'reply-peer',
      seq: 4,
      threadRootId: 'post-1',
      text: 'Ответил тебе',
      author: peer,
      createdAt: '2026-12-28T11:05:00Z',
    } as unknown as ChatMessage;
    expect(
      patchConversationLastMessage(client, convId, watchedReply, 'user-me', {
        watchedThread: true,
      }),
    ).toBe(true);
    const afterPeer = client.getQueryData<{ items: ConversationListItem[] }>(
      chatKeys.conversations(),
    )?.items[0];
    expect(afterPeer?.lastMessage?.id).toBe('reply-peer');
    expect(afterPeer?.lastActivityAt).toBe('2026-12-28T11:05:00Z');
    expect(afterPeer?.unreadCount).toBe(1);

    // После снятия «Следить» mergeStaleConversationRow доверяет откату сервера к корневому посту.
    markThreadUnwatched(convId, 'post-1');
    const rolledBack = mergeStaleConversationRow(afterPeer, channelConv);
    expect(rolledBack.lastMessage?.id).toBe('post-1');
    expect(rolledBack.lastActivityAt).toBe('2026-12-10T10:00:00Z');
    resetDeletedMessagesState();
  });

  it('входящее в прочитанную беседу сразу попадает в кэш «Новые» и локальную сводку (#2000)', () => {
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
