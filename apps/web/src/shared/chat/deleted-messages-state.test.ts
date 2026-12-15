// @vitest-environment jsdom
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EMPTY_UNREAD_BUCKETS,
  type ChatMessage,
  type ConversationListItem,
  type Paginated,
} from '@nodus/contracts';

import { chatKeys } from './chat-keys.js';
import { favoriteKeys } from './favorites-api.js';
import {
  addPendingDeletes,
  filterPendingDeletedPage,
  isMessageDeleted,
  isPendingDelete,
  markMessagesDeleted,
  patchConversationLastMessageOnDelete,
  removePendingDeletes,
  resetDeletedMessagesState,
  unmarkMessagesDeleted,
} from './deleted-messages-state.js';
import { collectLiveReplyTargetIds } from './message-cache.js';
import {
  mergeStaleConversationPage,
  patchConversationLastMessage,
} from './ws-apply-conversations.js';
import { createRealtimeInvalidator } from '../socket/socket-invalidation.js';

const makeMessage = (overrides: Partial<ChatMessage> = {}): ChatMessage => ({
  id: 'm1',
  conversationId: 'conv-1',
  seq: 1,
  clientMessageId: 'cid-1',
  author: { id: 'u1', displayName: 'Иван', avatarUrl: null },
  text: 'Первое',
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
  createdAt: '2026-12-15T10:00:00Z',
  ...overrides,
});

const makeConversation = (lastMessage: ChatMessage | null): ConversationListItem => ({
  id: 'conv-1',
  type: 'direct',
  title: 'Диалог',
  avatarUrl: null,
  myRole: 'member',
  permissions: {
    changeInfo: 'owner',
    addMembers: 'owner',
    removeMembers: 'owner',
    post: 'member',
    manageSettings: 'owner',
  },
  draft: null,
  visibility: null,
  description: null,
  project: null,
  task: null,
  letter: null,
  membersCount: 2,
  membersPreview: [],
  pinned: false,
  muted: false,
  snoozed: false,
  following: true,
  readOnly: false,
  canJoin: false,
  myLastReadSeq: lastMessage?.seq ?? 0,
  unreadCount: 0,
  unread: EMPTY_UNREAD_BUCKETS,
  lastMessage,
  lastActivityAt: lastMessage?.createdAt ?? null,
});

describe('deleted-messages-state и обновление lastMessage при удалении (#1525)', () => {
  beforeEach(() => {
    resetDeletedMessagesState();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetDeletedMessagesState();
  });

  it('отслеживает ref-count активных удалений и фильтрует их из промежуточного ответа GET /messages', () => {
    const m1 = makeMessage({ id: 'm1', seq: 1 });
    const m2 = makeMessage({ id: 'm2', seq: 2 });
    const m3 = makeMessage({ id: 'm3', seq: 3 });

    addPendingDeletes(['m2', 'm3']);
    addPendingDeletes(['m2']); // пересекающийся запрос
    expect(isPendingDelete('m2')).toBe(true);
    expect(isPendingDelete('m1')).toBe(false);

    const filtered = filterPendingDeletedPage({ items: [m1, m2, m3], nextCursor: null });
    expect(filtered.items.map((m) => m.id)).toEqual(['m1']);

    removePendingDeletes(['m2']);
    expect(isPendingDelete('m2')).toBe(true); // ещё держит 1 счётчик
    removePendingDeletes(['m2', 'm3']);
    expect(isPendingDelete('m2')).toBe(false);
    expect(isPendingDelete('m3')).toBe(false);

    const unfiltered = filterPendingDeletedPage({ items: [m1, m2], nextCursor: null });
    expect(unfiltered.items.map((m) => m.id)).toEqual(['m1', 'm2']);
  });

  it('после удаления последнего сообщения мгновенно переключает превью на предыдущее и не даёт mergeStaleConversationPage вернуть удалённое', () => {
    const qc = new QueryClient();
    const prev = makeMessage({
      id: 'm1',
      seq: 1,
      text: 'Предыдущее',
      createdAt: '2026-12-15T10:00:00Z',
    });
    const deleted = makeMessage({
      id: 'm2',
      seq: 2,
      text: 'Удаляемое',
      createdAt: '2026-12-15T10:05:00Z',
    });

    qc.setQueryData<Paginated<ChatMessage>>(chatKeys.messages('conv-1'), {
      items: [prev],
      nextCursor: null,
    });
    qc.setQueryData<Paginated<ConversationListItem>>(chatKeys.conversations(), {
      items: [makeConversation(deleted)],
      nextCursor: null,
    });

    markMessagesDeleted([deleted.id]);
    expect(isMessageDeleted(deleted.id)).toBe(true);

    // Запоздалое WS-эхо удалённого сообщения не должно возвращать его в превью.
    expect(patchConversationLastMessage(qc, 'conv-1', deleted, 'u1')).toBe(false);

    // Оптимистичный патч сразу переключает список чатов на предыдущее сообщение и даёт I4-откат.
    const rollback = patchConversationLastMessageOnDelete(qc, 'conv-1', new Set([deleted.id]));
    const afterPatch = qc.getQueryData<Paginated<ConversationListItem>>(chatKeys.conversations());
    expect(afterPatch?.items[0]?.lastMessage?.id).toBe('m1');

    // Устаревший in-flight ответ сервера со свежеудалённым `deleted` не перезатирает уже откатанный кэш.
    const mergedStaleServer = mergeStaleConversationPage(qc, chatKeys.conversations(), {
      items: [makeConversation(deleted)],
      nextCursor: null,
    });
    expect(mergedStaleServer.items[0]?.lastMessage?.id).toBe('m1');

    // При сетевой ошибке функция отката возвращает прежнее превью беседы (I4).
    rollback();
    const afterRollback = qc.getQueryData<Paginated<ConversationListItem>>(
      chatKeys.conversations(),
    );
    expect(afterRollback?.items[0]?.lastMessage?.id).toBe('m2');

    // Даже если в кэше списка ещё висело удалённое `seq=2`, `mergeStaleConversationPage`
    // принимает серверный откат на `seq=1` (или `null`), а не воскрешает удалённое.
    const mergedPrev = mergeStaleConversationPage(qc, chatKeys.conversations(), {
      items: [makeConversation(prev)],
      nextCursor: null,
    });
    expect(mergedPrev.items[0]?.lastMessage?.id).toBe('m1');

    const mergedEmpty = mergeStaleConversationPage(qc, chatKeys.conversations(), {
      items: [makeConversation(null)],
      nextCursor: null,
    });
    expect(mergedEmpty.items[0]?.lastMessage).toBeNull();

    // Откат при ошибке снимает пометку удаления.
    unmarkMessagesDeleted([deleted.id]);
    expect(isMessageDeleted(deleted.id)).toBe(false);
  });

  it('при активном локальном удалении WS chat.message_deleted пропускает только messages/list, но обновляет vault, favorites и одиночную строку беседы', () => {
    vi.useFakeTimers();
    const qc = new QueryClient();
    qc.setQueryData(chatKeys.byTask('t1'), makeConversation(null));
    const spy = vi.spyOn(qc, 'invalidateQueries');

    addPendingDeletes(['m-del']);
    const invalidator = createRealtimeInvalidator(qc);
    invalidator.handle({
      type: 'chat.message_deleted',
      payload: { conversationId: 'conv-1', messageId: 'm-del' },
      seq: 1,
      ts: '2026-12-15T10:00:00Z',
    } as never);
    vi.advanceTimersByTime(1500);

    const keys = spy.mock.calls.map((c) =>
      JSON.stringify((c[0] as { queryKey?: unknown[] }).queryKey),
    );
    expect(keys).not.toContain(JSON.stringify(chatKeys.messages('conv-1')));
    expect(keys).not.toContain(JSON.stringify(chatKeys.conversations()));
    expect(keys.some((k) => k.includes('vault') && k.includes('conv-1'))).toBe(true);
    expect(keys).toContain(JSON.stringify(favoriteKeys.all));
    expect(keys).toContain(JSON.stringify(chatKeys.byTask('t1')));
    expect(isMessageDeleted('m-del')).toBe(true);

    removePendingDeletes(['m-del']);
    vi.useRealTimers();
  });

  it('collectLiveReplyTargetIds за один проход собирает id сообщений с живыми ответами и тредами', () => {
    const qc = new QueryClient();
    qc.setQueryData<Paginated<ChatMessage>>(chatKeys.messages('conv-1'), {
      items: [
        makeMessage({ id: 'root-1', seq: 1 }),
        makeMessage({
          id: 'reply-1',
          seq: 2,
          reply: {
            id: 'root-1',
            text: 'x',
            quoteText: null,
            attachmentKind: null,
            author: { id: 'u1', displayName: 'Иван', avatarUrl: null },
            deleted: false,
            obliterated: false,
          },
        }),
        makeMessage({ id: 'thread-1', seq: 3, threadRootId: 'post-1' }),
        makeMessage({
          id: 'dead-reply',
          seq: 4,
          deletedAt: '2026-12-15T10:01:00Z',
          threadRootId: 'dead-target',
        }),
      ],
      nextCursor: null,
    });
    const targets = collectLiveReplyTargetIds(qc, 'conv-1');
    expect(targets.has('root-1')).toBe(true);
    expect(targets.has('post-1')).toBe(true);
    expect(targets.has('dead-target')).toBe(false);
  });
});
