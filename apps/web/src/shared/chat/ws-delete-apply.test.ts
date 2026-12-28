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
import {
  addPendingDeletes,
  removePendingDeletes,
  resetDeletedMessagesState,
} from './deleted-messages-state.js';
import { mergeStaleConversationPage } from './ws-apply-conversations.js';
import { createRealtimeInvalidator } from '../socket/socket-invalidation.js';

/** Фабрика тестового сообщения чата для проверки WS-удаления (#1956). */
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

/** Фабрика строки беседы списка чатов для проверки обновления `lastMessage`. */
const makeConversation = (lastMessage: ChatMessage | null): ConversationListItem => ({
  id: 'conv-1',
  type: 'project_channel',
  title: 'Канал',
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

/** Фабрика объекта цитаты `reply` для тестовых сообщений. */
const makeReply = (
  id: string,
  text: string,
  extra: Partial<NonNullable<ChatMessage['reply']>> = {},
): NonNullable<ChatMessage['reply']> => ({
  id,
  text,
  quoteText: null,
  attachmentKind: null,
  author: { id: 'u1', displayName: 'Иван', avatarUrl: null },
  deleted: false,
  obliterated: false,
  ...extra,
});

/** Отправляет в invalidator WS-событие `chat.message_deleted`. */
const emitDeleted = (
  invalidator: ReturnType<typeof createRealtimeInvalidator>,
  messageId: string,
  obliterated: boolean,
  seq: number,
) =>
  invalidator.handle({
    type: 'chat.message_deleted',
    payload: { conversationId: 'conv-1', messageId, obliterated },
    seq,
    ts: '2026-12-28T11:17:34Z',
  } as never);

describe('Локальный патч WS chat.message_deleted (#1956)', () => {
  beforeEach(() => {
    resetDeletedMessagesState();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    resetDeletedMessagesState();
  });

  it('при obliterated: false мгновенно превращает пост в надгробие, обнуляет реакции/цитаты и защищает превью', () => {
    vi.useFakeTimers();
    const qc = new QueryClient();
    const post = makeMessage({
      id: 'post-1',
      seq: 10,
      text: 'Шутка',
      reactions: [{ emoji: '🔥', count: 2, mine: false, users: [] }],
      pinned: true,
      urgent: true,
      threadRepliesCount: 1,
    });
    const reply = makeMessage({
      id: 'reply-1',
      seq: 11,
      threadRootId: 'post-1',
      replyToId: 'post-1',
      reply: makeReply('post-1', 'Шутка', { quoteText: 'Шут', attachmentKind: 'image' }),
    });
    qc.setQueryData<Paginated<ChatMessage>>(chatKeys.messages('conv-1'), {
      items: [post, reply],
      nextCursor: 'older-cursor',
    });
    qc.setQueryData<Paginated<ChatMessage>>(chatKeys.thread('conv-1', 'post-1'), {
      items: [post, reply],
      nextCursor: null,
    });
    qc.setQueryData<Paginated<ConversationListItem>>(chatKeys.conversations(), {
      items: [makeConversation(post)],
      nextCursor: null,
    });

    const invalidator = createRealtimeInvalidator(qc);
    emitDeleted(invalidator, 'post-1', false, 2);

    for (const key of [chatKeys.messages('conv-1'), chatKeys.thread('conv-1', 'post-1')]) {
      const page = qc.getQueryData<Paginated<ChatMessage>>(key);
      expect(page?.items.find((m) => m.id === 'post-1')).toMatchObject({
        deletedAt: expect.any(String),
        text: '',
        reactions: [],
        attachments: [],
        pinned: false,
        urgent: false,
      });
      expect(page?.items.find((m) => m.id === 'reply-1')?.reply).toMatchObject({
        id: 'post-1',
        deleted: true,
        obliterated: false,
        text: '',
        quoteText: null,
        attachmentKind: null,
      });
    }
    const listAfter = qc.getQueryData<Paginated<ConversationListItem>>(chatKeys.conversations());
    expect(listAfter?.items[0]?.lastMessage?.deletedAt).not.toBeNull();
    expect(listAfter?.items[0]?.lastMessage?.text).toBe('');

    // Устаревший in-flight ответ GET /conversations с живым текстом не откатывает надгробие,
    // а свежий ответ сервера с точным deletedAt принимается.
    const staleMerged = mergeStaleConversationPage(qc, chatKeys.conversations(), {
      items: [makeConversation(post)],
      nextCursor: null,
    });
    expect(staleMerged.items[0]?.lastMessage?.deletedAt).not.toBeNull();
    expect(staleMerged.items[0]?.lastMessage?.text).toBe('');

    const serverTombstone = makeMessage({ ...post, text: '', deletedAt: '2026-12-28T11:17:34Z' });
    const freshMerged = mergeStaleConversationPage(qc, chatKeys.conversations(), {
      items: [makeConversation(serverTombstone)],
      nextCursor: null,
    });
    expect(freshMerged.items[0]?.lastMessage?.deletedAt).toBe('2026-12-28T11:17:34Z');

    invalidator.dispose();
  });

  it('при obliterated: true убирает ответ из ленты/треда, уменьшает threadRepliesCount корня и откатывает lastMessage', () => {
    vi.useFakeTimers();
    const qc = new QueryClient();
    const root = makeMessage({ id: 'root-1', seq: 1, text: 'Корень', threadRepliesCount: 2 });
    const answer = makeMessage({ id: 'ans-1', seq: 2, text: 'Ответ', threadRootId: 'root-1' });
    const quoting = makeMessage({
      id: 'ans-2',
      seq: 3,
      threadRootId: 'root-1',
      replyToId: 'ans-1',
      reply: makeReply('ans-1', 'Ответ'),
    });
    // Корень лежит в ленте, а ответ — только в открытом треде (независимость от порядка кэшей).
    qc.setQueryData<Paginated<ChatMessage>>(chatKeys.messages('conv-1'), {
      items: [root],
      nextCursor: null,
    });
    qc.setQueryData<Paginated<ChatMessage>>(chatKeys.thread('conv-1', 'root-1'), {
      items: [root, answer, quoting],
      nextCursor: null,
    });
    qc.setQueryData<Paginated<ConversationListItem>>(chatKeys.conversations(), {
      items: [makeConversation(answer)],
      nextCursor: null,
    });

    const invalidator = createRealtimeInvalidator(qc);
    emitDeleted(invalidator, 'ans-1', true, 3);

    expect(
      qc.getQueryData<Paginated<ChatMessage>>(chatKeys.messages('conv-1'))?.items[0]
        ?.threadRepliesCount,
    ).toBe(1);
    const thread = qc.getQueryData<Paginated<ChatMessage>>(chatKeys.thread('conv-1', 'root-1'));
    expect(thread?.items.map((m) => m.id)).toEqual(['root-1', 'ans-2']);
    expect(thread?.items[0]?.threadRepliesCount).toBe(1);
    expect(thread?.items[1]?.reply).toMatchObject({
      id: 'ans-1',
      deleted: true,
      obliterated: true,
      text: '',
    });
    const list = qc.getQueryData<Paginated<ConversationListItem>>(chatKeys.conversations());
    expect(list?.items[0]?.lastMessage?.id).toBe('root-1');

    invalidator.dispose();
  });

  it('не затирает lastMessage в null для неоткрытой беседы и патчит цитаты при активном pendingDelete', () => {
    vi.useFakeTimers();
    const qc = new QueryClient();
    const last = makeMessage({ id: 'unopened-1', seq: 5, text: 'Последнее' });
    qc.setQueryData<Paginated<ConversationListItem>>(chatKeys.conversations(), {
      items: [makeConversation(last)],
      nextCursor: null,
    });

    const invalidator = createRealtimeInvalidator(qc);
    // Лента conv-1 не загружена — obliterated: true не сбрасывает превью в null до рефетча.
    emitDeleted(invalidator, 'unopened-1', true, 4);
    expect(
      qc.getQueryData<Paginated<ConversationListItem>>(chatKeys.conversations())?.items[0]
        ?.lastMessage?.id,
    ).toBe('unopened-1');
    // Пропускаем отложенный batcher от первого события, чтобы не смешивать его со шпионом ниже.
    vi.advanceTimersByTime(1500);

    // Своё удаление в полёте (`isPendingDelete === true`): цитата в догруженной истории
    // обновляется сразу, а промежуточный HTTP-рефетч остаётся подавленным (#1525, #1956).
    const quoting = makeMessage({
      id: 'q-1',
      seq: 20,
      replyToId: 'own-1',
      reply: makeReply('own-1', 'Свой текст'),
    });
    qc.setQueryData<Paginated<ChatMessage>>(chatKeys.messages('conv-1'), {
      items: [quoting],
      nextCursor: null,
    });
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries');
    addPendingDeletes(['own-1']);
    emitDeleted(invalidator, 'own-1', true, 5);
    vi.advanceTimersByTime(1500);

    expect(
      qc.getQueryData<Paginated<ChatMessage>>(chatKeys.messages('conv-1'))?.items[0]?.reply,
    ).toMatchObject({ id: 'own-1', deleted: true, obliterated: true, text: '' });
    const invalidated = invalidateSpy.mock.calls.map((c) =>
      JSON.stringify((c[0] as { queryKey?: unknown[] }).queryKey),
    );
    expect(invalidated).not.toContain(JSON.stringify(chatKeys.messages('conv-1')));
    expect(invalidated).not.toContain(JSON.stringify(chatKeys.conversations()));

    removePendingDeletes(['own-1']);
    invalidator.dispose();
  });
});
