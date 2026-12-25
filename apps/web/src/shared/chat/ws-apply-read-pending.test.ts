import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import {
  EMPTY_UNREAD_BUCKETS,
  type ChatMessage,
  type ConversationListItem,
  type UserRef,
} from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';
import { chatKeys } from './chat-keys.js';
import { applyReadEvent, applySentMessage } from './ws-apply.js';
import { mergeStaleConversationItem } from './ws-apply-conversations.js';
import {
  applyBufferedReadsToMessage,
  pruneRemovedReader,
  reapplyRecentReadsSince,
} from './ws-apply-read-by.js';

/**
 * Гонка чужой квитанции `chat.message_read` против летящего темпа `seq: 0` (#1638):
 * если собеседник успел прочитать сообщение до замены оптимистичного темпа на
 * серверную запись, квитанция буферизуется и применяется при подтверждении.
 */

const CONV = 'conv-race-1';
const ME = '00000000-0000-4000-8000-000000000011';
const READER = '00000000-0000-4000-8000-000000000022';
const ME_REF: UserRef = { id: ME, displayName: 'Автор', avatarUrl: null };
const READER_REF: UserRef = { id: READER, displayName: 'Собеседник', avatarUrl: null };

function makeMsg(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'm-1',
    conversationId: CONV,
    seq: 10,
    clientMessageId: 'cid-10',
    author: ME_REF,
    text: 'привет',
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
    createdAt: '2026-12-17T10:00:00Z',
    ...overrides,
  };
}

function makeConv(): ConversationListItem {
  return {
    id: CONV,
    type: 'group',
    title: 'Группа',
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
    membersPreview: [ME_REF, READER_REF],
    membersCount: 2,
    lastMessage: null,
    lastActivityAt: null,
    unreadCount: 0,
    unread: EMPTY_UNREAD_BUCKETS,
    myLastReadSeq: 0,
    pinned: false,
    muted: false,
    snoozed: false,
  };
}

beforeEach(() => {
  useAuthStore.setState({
    user: { id: ME, displayName: 'Автор', email: 'author@nodus.by', permissions: [] },
  });
});

afterEach(() => {
  useAuthStore.setState({ user: null });
});

describe('буферизация чужой квитанции на время seq=0 (#1638)', () => {
  it('квитанция, пришедшая раньше замены темпа, не теряется после applySentMessage', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(chatKeys.conversations(), { items: [makeConv()], nextCursor: null });
    qc.setQueryData(chatKeys.messages(CONV), {
      items: [makeMsg({ id: 'temp-10', seq: 0, clientMessageId: 'cid-10' })],
      nextCursor: null,
    });

    // Собеседник прочитал seq=10, пока у отправителя ещё висит temp (seq=0).
    applyReadEvent(qc, {
      conversationId: CONV,
      userId: READER,
      upToSeq: 10,
      readAt: '2026-12-17T10:00:02Z',
      threadRootId: null,
    });

    // Приходит серверное подтверждение сообщения.
    applySentMessage(qc, {
      conversationId: CONV,
      threadRootId: null,
      message: makeMsg({ id: 'server-10', seq: 10, clientMessageId: 'cid-10' }),
    });

    const items = qc.getQueryData<{ items: ChatMessage[] }>(chatKeys.messages(CONV))?.items ?? [];
    expect(items[0]?.id).toBe('server-10');
    expect(items[0]?.readBy.map((u) => u.id)).toEqual([READER]);
    expect(items[0]?.readAt).toBe('2026-12-17T10:00:02Z');
  });

  it('pruneRemovedReader вычищает буферизованную квитанцию исключённого участника', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(chatKeys.conversations(), { items: [makeConv()], nextCursor: null });
    qc.setQueryData(chatKeys.messages(CONV), {
      items: [makeMsg({ id: 'temp-11', seq: 0, clientMessageId: 'cid-11' })],
      nextCursor: null,
    });

    applyReadEvent(qc, {
      conversationId: CONV,
      userId: READER,
      upToSeq: 11,
      readAt: '2026-12-17T10:00:03Z',
      threadRootId: null,
    });
    pruneRemovedReader(qc, CONV, READER);

    const confirmed = applyBufferedReadsToMessage(
      qc,
      CONV,
      makeMsg({ id: 'server-11', seq: 11, clientMessageId: 'cid-11' }),
      ME,
      false,
    );
    expect(confirmed.readBy).toEqual([]);
  });

  it('reapplyRecentReadsSince накатывает квитанции, пришедшие во время полёта GET /messages, не откатывая readBy/readAt (#1880)', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(chatKeys.conversations(), { items: [makeConv()], nextCursor: null });
    const msg12 = makeMsg({ id: 'server-12', seq: 12, clientMessageId: 'cid-12' });
    qc.setQueryData(chatKeys.messages(CONV), { items: [msg12], nextCursor: null });

    const fetchStartedAt = Date.now();
    // Во время полёта GET /messages прилетело WS chat.message_read.
    applyReadEvent(qc, {
      conversationId: CONV,
      userId: READER,
      upToSeq: 12,
      readAt: '2026-12-25T11:46:02Z',
      threadRootId: null,
    });

    // Серверный ответ GET /messages снят до квитанции (readBy: [], readAt: null).
    const staleServerItems = [makeMsg({ id: 'server-12', seq: 12, clientMessageId: 'cid-12' })];
    const preserved = reapplyRecentReadsSince(
      qc,
      CONV,
      staleServerItems,
      fetchStartedAt,
      ME,
      false,
    );
    expect(preserved[0]?.readBy.map((u) => u.id)).toEqual([READER]);
    expect(preserved[0]?.readAt).toBe('2026-12-25T11:46:02Z');

    // Запрос, стартовавший ПОЗЖЕ записи квитанции, не воскрешает старую квитанцию.
    const laterServerItems = [makeMsg({ id: 'server-12', seq: 12, clientMessageId: 'cid-12' })];
    const notResurrected = reapplyRecentReadsSince(
      qc,
      CONV,
      laterServerItems,
      fetchStartedAt + 5_000,
      ME,
      false,
    );
    expect(notResurrected[0]?.readBy).toEqual([]);
    expect(notResurrected[0]?.readAt).toBeNull();
  });

  it('mergeStaleConversationItem распаковывает обёртку byProjectNode ({ conversation, node }) (#1880)', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const key = chatKeys.byProjectNode('p-1', 'n-1');
    const cachedConv = {
      ...makeConv(),
      lastMessage: makeMsg({ id: 'm-5', seq: 5, readAt: '2026-12-25T11:46:02Z' }),
    };
    qc.setQueryData(key, { conversation: cachedConv, node: { id: 'n-1' } });
    const staleIncoming = {
      ...makeConv(),
      lastMessage: makeMsg({ id: 'm-5', seq: 5, readAt: null }),
    };
    const merged = mergeStaleConversationItem(qc, key, staleIncoming);
    expect(merged.lastMessage?.readAt).toBe('2026-12-25T11:46:02Z');
  });
});
