// @vitest-environment jsdom
import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConversationListItem, RealtimeEnvelope } from '@nodus/contracts';

import { resetRecentInvalidations } from '../api/task-invalidate.js';
import { useAuthStore } from '../auth-store.js';
import { chatKeys } from '../chat/chat-keys.js';
import { createRealtimeInvalidator } from './socket-invalidation.js';

/**
 * #1595: пустой личный чат прогревается одиночными ключами
 * (`warmDirectConversationCache`) и отсутствует в кэшах списков, пока на
 * сервере нет живого сообщения или черновика. Первый входящий
 * `chat.message_sent` с полным DTO обязан перечитать список бесед, а не
 * считать строку «известной» по одиночному кэшу.
 */

const ME = '00000000-0000-4000-8000-0000000000a1';
const COLLEAGUE = '00000000-0000-4000-8000-0000000000a2';
const CONV = '00000000-0000-4000-8000-0000000000c9';
const LIST = JSON.stringify(['chat', 'conversations']);

const event = (
  type: string,
  payload: Record<string, unknown>,
  actorId?: string,
): RealtimeEnvelope =>
  ({
    type,
    payload,
    seq: 1,
    ts: '2026-12-16T00:00:00.000Z',
    ...(actorId ? { actorId } : {}),
  }) as RealtimeEnvelope;

const invalidated = (spy: { mock: { calls: ReadonlyArray<readonly unknown[]> } }): string[] =>
  spy.mock.calls.map((c) => JSON.stringify((c[0] as { queryKey: unknown[] }).queryKey));

const messageSent = (seq: number, messageId: string) =>
  event(
    'chat.message_sent',
    {
      conversationId: CONV,
      threadRootId: null,
      message: {
        id: messageId,
        conversationId: CONV,
        seq,
        clientMessageId: `client-${seq}`,
        author: { id: COLLEAGUE, displayName: 'Коллега', avatarUrl: null },
        text: 'Привет',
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
        createdAt: '2026-12-16T00:00:00.000Z',
      },
    },
    COLLEAGUE,
  );

describe('message_sent в пустую личку перечитывает список бесед (#1595)', () => {
  afterEach(() => {
    resetRecentInvalidations();
    useAuthStore.setState({ status: 'anonymous', accessToken: null, user: null });
    vi.useRealTimers();
  });

  it('одиночный кэш warmDirectConversationCache без строки в списках → список инвалидируется', () => {
    vi.useFakeTimers();
    useAuthStore.setState({
      status: 'authenticated',
      accessToken: 't',
      user: { id: ME, email: 'me@nodus.by', displayName: 'Я', permissions: [] },
    });
    const client = new QueryClient();
    const row = {
      id: CONV,
      type: 'direct',
      snoozed: false,
      lastMessage: null,
      draft: null,
    } as unknown as ConversationListItem;
    client.setQueryData(chatKeys.conversation(CONV), row);
    client.setQueryData(chatKeys.conversationLookup(CONV), row);
    const invalidateQueries = vi.spyOn(client, 'invalidateQueries');
    const invalidator = createRealtimeInvalidator(client);

    invalidator.handle(messageSent(1, 'm-1'));
    vi.advanceTimersByTime(1_500);
    expect(invalidated(invalidateQueries)).toContain(LIST);
    invalidator.dispose();
  });

  it('строка только в фильтрованном scoped-поиске (сервер обходит фильтр видимости) → список инвалидируется', () => {
    vi.useFakeTimers();
    useAuthStore.setState({
      status: 'authenticated',
      accessToken: 't',
      user: { id: ME, email: 'me@nodus.by', displayName: 'Я', permissions: [] },
    });
    const client = new QueryClient();
    const row = {
      id: CONV,
      type: 'direct',
      snoozed: false,
      lastMessage: null,
      draft: null,
    } as unknown as ConversationListItem;
    // Ключ scoped с объектом фильтра (поиск) — length 5: пустой direct
    // находится поиском, но в обычном списке его нет.
    const searchKey = chatKeys.scoped('chats', 'Борис', false, false);
    expect(searchKey).toHaveLength(5);
    client.setQueryData(searchKey, {
      pages: [{ items: [row], nextCursor: null }],
      pageParams: [null],
    });
    const invalidateQueries = vi.spyOn(client, 'invalidateQueries');
    const invalidator = createRealtimeInvalidator(client);

    invalidator.handle(messageSent(1, 'm-1'));
    vi.advanceTimersByTime(1_500);
    expect(invalidated(invalidateQueries)).toContain(LIST);
    invalidator.dispose();
  });

  it('строка уже в нефильтрованном кэше списка → остаётся оптимизированный путь без рефетча списка', () => {
    vi.useFakeTimers();
    useAuthStore.setState({
      status: 'authenticated',
      accessToken: 't',
      user: { id: ME, email: 'me@nodus.by', displayName: 'Я', permissions: [] },
    });
    const client = new QueryClient();
    const row = {
      id: CONV,
      type: 'direct',
      snoozed: false,
      lastMessage: null,
      draft: null,
    } as unknown as ConversationListItem;
    const scopedKey = chatKeys.scoped('chats', undefined, false, false);
    client.setQueryData(scopedKey, {
      pages: [{ items: [row], nextCursor: null }],
      pageParams: [null],
    });
    const invalidateQueries = vi.spyOn(client, 'invalidateQueries');
    const invalidator = createRealtimeInvalidator(client);

    invalidator.handle(messageSent(1, 'm-1'));
    vi.advanceTimersByTime(1_500);
    expect(invalidated(invalidateQueries)).not.toContain(LIST);
    expect(invalidated(invalidateQueries)).toContain(JSON.stringify(chatKeys.unreadSummary()));
    invalidator.dispose();
  });
});
