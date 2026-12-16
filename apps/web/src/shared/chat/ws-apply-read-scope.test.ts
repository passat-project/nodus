// Область квитанции чтения (#1026): WS-событие ленты не ставит галку
// ответам треда и наоборот. Вынесено из `ws-apply.test.ts` (I5, ≤ 500 строк).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import {
  EMPTY_UNREAD_BUCKETS,
  type ChatMessage,
  type ConversationListItem,
  type UserRef,
} from '@nodus/contracts';

import { chatKeys } from './chat-keys.js';
import { useAuthStore } from '../auth-store.js';
import { applyReadEvent } from './ws-apply.js';
import {
  mergeStaleConversationPage,
  patchConversationReadAt,
  pruneRemovedReader,
} from './ws-apply-conversations.js';

const CONV = 'conv-1';
const ROOT = 'root-1';
const ME = '00000000-0000-4000-8000-000000000001';
const READER = '00000000-0000-4000-8000-000000000002';
const READER_REF: UserRef = { id: READER, displayName: 'Читатель', avatarUrl: null };
const ME_REF: UserRef = { id: ME, displayName: 'Я', avatarUrl: null };

const msg = (overrides: Partial<ChatMessage> = {}): ChatMessage => ({
  id: 'm1',
  conversationId: CONV,
  seq: 1,
  clientMessageId: 'client-1',
  author: ME_REF,
  text: 'текст',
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
  createdAt: '2026-09-25T10:00:00Z',
  ...overrides,
});

const conversation = (): ConversationListItem => ({
  id: CONV,
  type: 'group',
  title: 'беседа',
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
  membersPreview: [READER_REF],
  membersCount: 2,
  lastMessage: null,
  lastActivityAt: null,
  unreadCount: 0,
  unread: EMPTY_UNREAD_BUCKETS,
  myLastReadSeq: 0,
  pinned: false,
  muted: false,
  snoozed: false,
});

function seed(client: QueryClient, items: ChatMessage[]): void {
  client.setQueryData(chatKeys.conversations(), { items: [conversation()], nextCursor: null });
  client.setQueryData(chatKeys.messages(CONV), { items, nextCursor: null });
}

function items(client: QueryClient): ChatMessage[] {
  return client.getQueryData<{ items: ChatMessage[] }>(chatKeys.messages(CONV))?.items ?? [];
}

beforeEach(() => {
  useAuthStore.setState({
    user: { id: ME, displayName: 'Я', email: 'me@nodus.by', permissions: [] },
  });
});

afterEach(() => {
  useAuthStore.setState({ user: null });
});

describe('applyReadEvent: область квитанции (#1026)', () => {
  it('квитанция треда не ставит галку посту ленты и другому треду', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    seed(client, [
      msg({ id: 'post', seq: 5 }),
      msg({ id: 'reply', seq: 9, threadRootId: ROOT }),
      msg({ id: 'other-thread', seq: 10, threadRootId: 'root-2' }),
    ]);

    const applied = applyReadEvent(client, {
      conversationId: CONV,
      userId: READER,
      upToSeq: 9,
      readAt: '2026-09-27T10:00:00Z',
      threadRootId: ROOT,
    });

    expect(applied).toBe(true);
    const [post, reply, other] = items(client);
    expect(post?.readBy).toEqual([]);
    expect(reply?.readBy.map((r) => r.id)).toEqual([READER]);
    expect(other?.readBy).toEqual([]);
  });

  it('квитанция ленты не ставит галку ответам тредов', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    seed(client, [msg({ id: 'post', seq: 5 }), msg({ id: 'reply', seq: 9, threadRootId: ROOT })]);

    applyReadEvent(client, {
      conversationId: CONV,
      userId: READER,
      upToSeq: 9,
      readAt: '2026-09-27T10:00:00Z',
      threadRootId: null,
    });

    const [post, reply] = items(client);
    expect(post?.readBy.map((r) => r.id)).toEqual([READER]);
    expect(reply?.readBy).toEqual([]);
  });

  it('temp-сообщения (seq=0), системные логи и громкие правки после readAt не получают чужое прочтение (#1516, #1624)', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    seed(client, [
      msg({ id: 'temp', seq: 0 }),
      msg({ id: 'sys', kind: 'system', seq: 2 }),
      msg({
        id: 'edited-later',
        seq: 3,
        editedAt: '2026-09-27T10:05:00Z',
        editNotifiedAt: '2026-09-27T10:05:00Z',
      }),
      msg({ id: 'normal', seq: 4, editedAt: '2026-09-27T09:55:00Z' }),
    ]);

    const applied = applyReadEvent(client, {
      conversationId: CONV,
      userId: READER,
      upToSeq: 10,
      readAt: '2026-09-27T10:00:00Z',
    });

    expect(applied).toBe(true);
    const list = items(client);
    expect(list.find((m) => m.id === 'temp')?.readBy).toEqual([]);
    expect(list.find((m) => m.id === 'sys')?.readBy).toEqual([]);
    expect(list.find((m) => m.id === 'edited-later')?.readBy).toEqual([]);
    expect(list.find((m) => m.id === 'normal')?.readBy.map((r) => r.id)).toEqual([READER]);
  });

  it('чужое прочтение чужих сообщений в группе патчит readBy и возвращает true без лишнего рефетча (#1516, #1569)', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    seed(client, [
      msg({ id: 'theirs', author: { id: 'u3', displayName: 'Другой', avatarUrl: null }, seq: 2 }),
      msg({ id: 'reader-own', author: { id: READER, displayName: 'Ч', avatarUrl: null }, seq: 3 }),
    ]);

    const applied = applyReadEvent(client, {
      conversationId: CONV,
      userId: READER,
      upToSeq: 3,
      readAt: '2026-09-27T10:00:00Z',
    });
    expect(applied).toBe(true);
    expect(items(client)[0]?.readBy.map((r) => r.id)).toEqual([READER]);
    expect(items(client)[0]?.readAt).toBeNull();
    expect(items(client)[1]?.readBy).toEqual([]);
  });

  it('своё прочтение в группе добавляет меня в readBy чужих сообщений, но не своих (#1569)', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    seed(client, [
      msg({ id: 'mine', seq: 1 }),
      msg({
        id: 'theirs',
        author: { id: READER, displayName: 'Читатель', avatarUrl: null },
        seq: 2,
      }),
    ]);

    const applied = applyReadEvent(client, {
      conversationId: CONV,
      userId: ME,
      upToSeq: 5,
      readAt: '2026-09-27T10:00:00Z',
    });
    expect(applied).toBe(true);
    expect(items(client)[0]?.readBy).toEqual([]);
    expect(items(client)[1]?.readBy.map((r) => r.id)).toEqual([ME]);
    expect(items(client)[1]?.readAt).toBeNull();
  });

  it('patchConversationReadAt и mergeStaleConversationPage уважают editNotifiedAt и удаление участника (#1516, #1624)', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const edited = msg({
      id: 'm-edited',
      seq: 5,
      editedAt: '2026-09-27T10:05:00Z',
      editNotifiedAt: '2026-09-27T10:05:00Z',
      readAt: null,
    });
    client.setQueryData(chatKeys.conversations(), {
      items: [{ ...conversation(), lastMessage: edited, membersCount: 3 }],
      nextCursor: null,
    });
    // Задержанное событие с readAt < editedAt не должно ставить readAt.
    patchConversationReadAt(
      client,
      { conversationId: CONV, upToSeq: 5, readAt: '2026-09-27T10:00:00Z' },
      ME,
    );
    const afterStale = client.getQueryData<{ items: ConversationListItem[] }>(
      chatKeys.conversations(),
    );
    expect(afterStale?.items[0]?.lastMessage?.readAt).toBeNull();

    // После удаления единственного прочитавшего (membersCount уменьшился) серверный null не перетирается.
    client.setQueryData(chatKeys.conversations(), {
      items: [
        {
          ...conversation(),
          membersCount: 3,
          lastMessage: msg({ id: 'm-read', seq: 6, readAt: '2026-09-27T10:06:00Z' }),
        },
      ],
      nextCursor: null,
    });
    const merged = mergeStaleConversationPage(client, chatKeys.conversations(), {
      items: [
        {
          ...conversation(),
          membersCount: 2,
          lastMessage: msg({ id: 'm-read', seq: 6, readAt: null }),
        },
      ],
      nextCursor: null,
    });
    expect(merged.items[0]?.lastMessage?.readAt).toBeNull();
  });

  it('pruneRemovedReader локально убирает исключённого участника из readBy и сбрасывает readAt (#1516)', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    seed(client, [
      msg({ id: 'm1', seq: 1, readBy: [READER_REF], readAt: '2026-09-27T10:00:00Z' }),
      msg({
        id: 'm2',
        seq: 2,
        readBy: [READER_REF, { id: 'u3', displayName: 'Другой', avatarUrl: null }],
        readAt: '2026-09-27T10:00:00Z',
      }),
    ]);
    pruneRemovedReader(client, CONV, READER);
    const list = items(client);
    expect(list[0]?.readBy).toEqual([]);
    expect(list[0]?.readAt).toBeNull();
    expect(list[1]?.readBy.map((r) => r.id)).toEqual(['u3']);
    expect(list[1]?.readAt).toBe('2026-09-27T10:00:00Z');
  });
});
