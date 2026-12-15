// @vitest-environment jsdom
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  NO_PROJECT_SPACE_ID,
  type ConversationListItem,
  type RealtimeEnvelope,
} from '@nodus/contracts';

import { resetRecentInvalidations } from '../api/task-invalidate.js';
import { useAuthStore } from '../auth-store.js';
import { chatKeys } from '../chat/chat-keys.js';
import { createRealtimeInvalidator } from './socket-invalidation.js';

/**
 * Покрытие реактивности пространств проектов, «Без проекта» и папок (#1585):
 * создание/обновление бесед, правка/удаление сообщений, опросы, ветки,
 * избранное и первое сообщение в пустой папке не требуют перезагрузки страницы,
 * а `direct`/`group`-чаты не вызывают лишних рефетчей `ProjectSpace`.
 */

const ME = '00000000-0000-4000-8000-0000000000a1';
const COLLEAGUE = '00000000-0000-4000-8000-0000000000a2';
const CONV = '00000000-0000-4000-8000-0000000000c1';
const LIST = JSON.stringify(['chat', 'conversations']);
const key = (k: readonly unknown[]) => JSON.stringify(k);

const event = (
  type: string,
  payload: Record<string, unknown>,
  actorId?: string,
): RealtimeEnvelope =>
  ({
    type,
    payload,
    seq: 1,
    ts: '2026-12-15T12:00:00.000Z',
    ...(actorId ? { actorId } : {}),
  }) as RealtimeEnvelope;

function setup(projectId: string, nodeId: string) {
  const client = new QueryClient();
  client.setQueryData(chatKeys.projectSpaceSummary(projectId), {
    tasksUnread: 0,
    lettersUnread: 0,
  });
  client.setQueryData(chatKeys.projectConversations(projectId, 'task'), {
    pages: [
      {
        items: [{ id: CONV, type: 'task', project: { id: projectId, name: 'П1' } }],
        nextCursor: null,
      },
    ],
    pageParams: [null],
  });
  client.setQueryData(chatKeys.byProjectNode(projectId, nodeId), {
    conversation: null,
    node: { id: nodeId },
  });
  return { client, invalidateQueries: vi.spyOn(client, 'invalidateQueries') };
}

const invalidated = (spy: { mock: { calls: unknown[][] } }): string[] =>
  spy.mock.calls.map((c) => JSON.stringify((c[0] as { queryKey: unknown[] }).queryKey));

describe('WS-реактивность пространств проекта (#1585)', () => {
  afterEach(() => {
    resetRecentInvalidations();
    useAuthStore.setState({ status: 'anonymous', accessToken: null, user: null });
    vi.useRealTimers();
  });

  it('conversation_created/updated и message_deleted обновляют пространства (list-джиттер) и карточку беседы (feed)', () => {
    vi.useFakeTimers();
    useAuthStore.setState({
      status: 'authenticated',
      accessToken: 't',
      user: { id: ME, email: 'me@nodus.by', displayName: 'Я', permissions: [] },
    });
    const P1 = '00000000-0000-4000-8000-000000000p1';
    const NODE = '00000000-0000-4000-8000-000000000n1';
    const { client, invalidateQueries } = setup(P1, NODE);
    const invalidator = createRealtimeInvalidator(client);

    invalidator.handle(
      event('chat.conversation_created', { conversationId: 'conv-new', type: 'task' }, ME),
    );
    // До закрытия list-окна (с джиттером 800 мс) коллективные витрины ещё не дёргаются.
    vi.advanceTimersByTime(320);
    expect(invalidated(invalidateQueries)).not.toContain(
      key(chatKeys.projectConversationsPrefix(P1)),
    );

    vi.advanceTimersByTime(1_200);
    const createdKeys = invalidated(invalidateQueries);
    expect(createdKeys).toContain(key(chatKeys.projectSpaceSummary(P1)));
    expect(createdKeys).toContain(key(chatKeys.projectConversationsPrefix(P1)));
    expect(createdKeys).toContain(key(chatKeys.projectFeed(P1)));
    expect(createdKeys).toContain(key(chatKeys.projectsLists()));

    invalidateQueries.mockClear();
    invalidator.handle(event('chat.conversation_updated', { conversationId: CONV }, COLLEAGUE));
    invalidator.handle(
      event('chat.message_deleted', { conversationId: CONV, messageId: 'm-1' }, COLLEAGUE),
    );
    // Точечная карточка беседы обновляется быстро на `feed`, а списки пространства — по `list`-окну.
    vi.advanceTimersByTime(320);
    expect(invalidated(invalidateQueries)).toContain(key(chatKeys.conversation(CONV)));
    vi.advanceTimersByTime(1_200);
    const updatedKeys = invalidated(invalidateQueries);
    expect(updatedKeys).toContain(key(chatKeys.projectConversationsPrefix(P1)));
    expect(updatedKeys).toContain(key(chatKeys.projectFeed(P1)));

    invalidator.dispose();
  });

  it('direct/group-чаты не вызывают лишних рефетчей открытого ProjectSpace', () => {
    vi.useFakeTimers();
    useAuthStore.setState({
      status: 'authenticated',
      accessToken: 't',
      user: { id: ME, email: 'me@nodus.by', displayName: 'Я', permissions: [] },
    });
    const P1 = '00000000-0000-4000-8000-000000000p1';
    const NODE = '00000000-0000-4000-8000-000000000n1';
    const { client, invalidateQueries } = setup(P1, NODE);
    // Кэш «Без проекта» и активный наблюдатель на пространстве проекта P1.
    client.setQueryData(chatKeys.projectSpaceSummary(NO_PROJECT_SPACE_ID), {
      tasksUnread: 0,
      lettersUnread: 0,
    });
    const observer = new QueryObserver(client, {
      queryKey: chatKeys.projectSpaceSummary(P1),
      queryFn: () => Promise.resolve({}),
    });
    const unsub = observer.subscribe(() => undefined);
    const invalidator = createRealtimeInvalidator(client);

    invalidator.handle(
      event('chat.conversation_created', { conversationId: 'conv-dm', type: 'direct' }, COLLEAGUE),
    );
    invalidator.handle(
      event(
        'chat.conversation_updated',
        { conversationId: 'conv-group-unknown', title: 'Переименовали' },
        COLLEAGUE,
      ),
    );
    invalidator.handle(
      event(
        'chat.message_edited',
        { conversationId: 'conv-group-unknown', messageId: 'm-dm' },
        COLLEAGUE,
      ),
    );
    vi.advanceTimersByTime(1_500);
    const keys = invalidated(invalidateQueries);
    expect(keys).toContain(LIST);
    expect(keys).not.toContain(key(chatKeys.projectSpaceSummary(P1)));
    expect(keys).not.toContain(key(chatKeys.projectConversationsPrefix(P1)));
    expect(keys).not.toContain(key(chatKeys.projectFeed(P1)));
    expect(keys).not.toContain(key(chatKeys.projectSpaceSummary(NO_PROJECT_SPACE_ID)));
    expect(keys).not.toContain(key(chatKeys.projectConversationsPrefix(NO_PROJECT_SPACE_ID)));

    unsub();
    invalidator.dispose();
  });

  it('project_activity открывает пустой чат папки, poll_closed и favorite_removed обновляют списки и ленту', () => {
    vi.useFakeTimers();
    useAuthStore.setState({
      status: 'authenticated',
      accessToken: 't',
      user: { id: ME, email: 'me@nodus.by', displayName: 'Я', permissions: [] },
    });
    const P1 = '00000000-0000-4000-8000-000000000p1';
    const NODE = '00000000-0000-4000-8000-000000000n1';
    const { client, invalidateQueries } = setup(P1, NODE);
    client.setQueryData(chatKeys.conversation(CONV), { id: CONV } as ConversationListItem);
    const invalidator = createRealtimeInvalidator(client);

    invalidator.handle(event('chat.project_activity', { projectId: P1 }, COLLEAGUE));
    invalidator.handle(event('chat.poll_closed', { conversationId: CONV }, COLLEAGUE));
    invalidator.handle(event('chat.favorite_removed', { userId: ME }, ME));
    vi.advanceTimersByTime(1_500);
    const keys = invalidated(invalidateQueries);
    expect(keys).toContain(key(chatKeys.byProjectNode(P1, NODE)));
    expect(keys).toContain(key(chatKeys.projectFeed(P1)));
    expect(keys).toContain(LIST);

    invalidator.dispose();
  });
});
