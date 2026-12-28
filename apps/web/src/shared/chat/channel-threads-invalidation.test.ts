import { QueryClient } from '@tanstack/react-query';
import type {
  ChatMessage,
  ConversationListItem,
  Paginated,
  ThreadStateList,
} from '@nodus/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useAuthStore } from '../auth-store.js';
import { dispatchSentConversationInvalidation } from '../socket/socket-invalidation-chat-space.js';
import type { EchoAwareBatcher } from '../socket/echo-batcher.js';
import { chatKeys } from './chat-keys.js';
import {
  conversationMembershipKeys,
  invalidateChatConversationMutation,
} from './conversation-list-invalidation.js';
import {
  markMessagesDeleted,
  patchConversationLastMessageOnDelete,
  resetDeletedMessagesState,
} from './deleted-messages-state.js';
import { prepareForeignReadEvent } from './read-receipt-coalescer.js';
import { mergeStaleConversationRow } from './ws-apply-conversations-merge.js';

const CONV = '00000000-0000-4000-8000-000000000001';
const ME = '00000000-0000-4000-8000-000000000010';
const OTHER = '00000000-0000-4000-8000-000000000020';
const ROOT = '00000000-0000-4000-8000-000000000100';
const REPLY = '00000000-0000-4000-8000-000000000200';

function makeMessage(over: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: ROOT,
    conversationId: CONV,
    seq: 10,
    author: { id: ME, displayName: 'Я', avatarUrl: null },
    clientMessageId: 'cm-1',
    text: 'Корневой пост',
    textFormat: 'plain',
    kind: 'text',
    block: null,
    urgent: false,
    replyToId: null,
    reply: null,
    threadRootId: null,
    threadRepliesCount: 1,
    forwardedFrom: null,
    attachments: [],
    reactions: [],
    poll: null,
    pinnedAt: null,
    editedAt: null,
    editNotifiedAt: null,
    deletedAt: null,
    readAt: null,
    readBy: [],
    createdAt: '2026-12-28T10:00:00.000Z',
    ...over,
  } as unknown as ChatMessage;
}

function makeChannel(over: Partial<ConversationListItem> = {}): ConversationListItem {
  return {
    id: CONV,
    type: 'project_channel',
    systemKey: null,
    title: 'Новости',
    description: null,
    visibility: 'open',
    permissions: {
      changeInfo: 'admin',
      addMembers: 'admin',
      removeMembers: 'admin',
      post: 'admin',
      manageSettings: 'owner',
    },
    avatarUrl: null,
    task: null,
    letter: null,
    project: null,
    node: null,
    entityClosed: false,
    lastMessageAt: '2026-12-28T10:00:00.000Z',
    lastActivityAt: '2026-12-28T11:00:00.000Z',
    myRole: 'member',
    pinned: false,
    muted: false,
    snoozed: false,
    hidden: false,
    following: true,
    draft: null,
    unreadCount: 0,
    unread: { urgent: 0, important: 0, normal: 0, quiet: 0 },
    myLastReadSeq: 10,
    membersCount: 5,
    membersPreview: [],
    lastMessage: makeMessage({
      id: REPLY,
      seq: 20,
      threadRootId: ROOT,
      text: 'Мой ответ в треде',
      createdAt: '2026-12-28T11:00:00.000Z',
    }),
    ...over,
  } as unknown as ConversationListItem;
}

afterEach(() => {
  resetDeletedMessagesState();
  useAuthStore.setState({ user: null });
});

describe('Регрессии валидации #1955 (кэш, галки, надгробия треда, анти-шторм WS)', () => {
  it('prepareForeignReadEvent обновляет галку readAt у ответа в треде канала даже без кэша ленты', () => {
    useAuthStore.setState({ user: { id: ME, displayName: 'Я', permissions: [] } as never });
    const qc = new QueryClient();
    const channel = makeChannel();
    qc.setQueryData<Paginated<ConversationListItem>>(chatKeys.conversations(), {
      items: [channel],
      nextCursor: null,
    });

    const queued = prepareForeignReadEvent(qc, {
      conversationId: CONV,
      userId: OTHER,
      upToSeq: 20,
      readAt: '2026-12-28T11:05:00.000Z',
      threadRootId: ROOT,
    });

    expect(queued).toBeNull();
    const updated = qc.getQueryData<Paginated<ConversationListItem>>(chatKeys.conversations());
    expect(updated?.items[0]?.lastMessage?.readAt).toBe('2026-12-28T11:05:00.000Z');
  });

  it('удалённый ответ треда (в т.ч. надгробие) не блокирует серверный откат lastMessage в mergeStaleConversationRow', () => {
    const qc = new QueryClient();
    const rootMsg = makeMessage({ id: ROOT, seq: 10, createdAt: '2026-12-28T10:00:00.000Z' });
    const channel = makeChannel();
    qc.setQueryData<Paginated<ChatMessage>>(chatKeys.messages(CONV), {
      items: [rootMsg],
      nextCursor: null,
    });
    qc.setQueryData<Paginated<ConversationListItem>>(chatKeys.conversations(), {
      items: [channel],
      nextCursor: null,
    });

    markMessagesDeleted([REPLY]);
    patchConversationLastMessageOnDelete(qc, CONV, new Set([REPLY]));

    const serverRolledBack = makeChannel({
      lastMessage: rootMsg,
      lastActivityAt: rootMsg.createdAt,
    });
    const merged = mergeStaleConversationRow(channel, serverRolledBack);
    expect(merged.lastMessage?.id).toBe(ROOT);
    expect(merged.lastActivityAt).toBe(rootMsg.createdAt);
  });

  it('invalidateChatConversationMutation и conversationMembershipKeys включают chatKeys.channelThreads', () => {
    const qc = new QueryClient();
    const spy = vi.spyOn(qc, 'invalidateQueries');

    invalidateChatConversationMutation(qc, CONV);

    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: chatKeys.channelThreads(CONV) }),
    );
    const membership = conversationMembershipKeys(qc, CONV);
    expect(membership).toContainEqual(chatKeys.channelThreads(CONV));
  });

  it('dispatchSentConversationInvalidation не рефетчит conversations() для наблюдаемых и подтверждённо ненаблюдаемых тредов', () => {
    useAuthStore.setState({ user: { id: ME, displayName: 'Я', permissions: [] } as never });
    const qc = new QueryClient();
    qc.setQueryData<Paginated<ConversationListItem>>(chatKeys.conversations(), {
      items: [makeChannel()],
      nextCursor: null,
    });
    qc.setQueryData<Paginated<ChatMessage>>(chatKeys.messages(CONV), {
      items: [
        makeMessage({ id: ROOT, author: { id: OTHER, displayName: 'Коллега', avatarUrl: null } }),
      ],
      nextCursor: null,
    });

    const pushed: unknown[][] = [];
    const batcher: EchoAwareBatcher = {
      push: (key) => {
        pushed.push([...key]);
      },
      flush: () => undefined,
      dispose: () => undefined,
    };

    // 1. Подтверждённо ненаблюдаемый чужой тред (чужой пост, без @упоминания и реплая) → 0 рефетчей списков.
    qc.setQueryData<ThreadStateList>(chatKeys.threadStates(CONV), { items: [] });
    dispatchSentConversationInvalidation({
      batcher,
      queryClient: qc,
      conversationId: CONV,
      own: false,
      threadRootId: ROOT,
      msgDto: { replyToId: null, reply: null, mentionedUserIds: [] },
    });
    expect(pushed).toEqual([]);

    // 2. Наблюдаемый тред → только unreadSummary без шторма conversations().
    qc.setQueryData<ThreadStateList>(chatKeys.threadStates(CONV), {
      items: [{ threadRootId: ROOT, watched: true, unreadCount: 1 }],
    });
    dispatchSentConversationInvalidation({
      batcher,
      queryClient: qc,
      conversationId: CONV,
      own: false,
      threadRootId: ROOT,
      msgDto: { replyToId: null, reply: null, mentionedUserIds: [] },
    });
    expect(pushed).toEqual([[...chatKeys.unreadSummary()]]);

    // 3. @упоминание в ненаблюдаемом треде → безопасный рефетч conversations().
    pushed.length = 0;
    qc.setQueryData<ThreadStateList>(chatKeys.threadStates(CONV), { items: [] });
    dispatchSentConversationInvalidation({
      batcher,
      queryClient: qc,
      conversationId: CONV,
      own: false,
      threadRootId: ROOT,
      msgDto: { replyToId: null, reply: null, mentionedUserIds: [ME] },
    });
    expect(pushed).toContainEqual([...chatKeys.conversations()]);
  });
});
