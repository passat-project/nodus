// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import {
  QueryClient,
  QueryClientProvider,
  QueryObserver,
  type QueryClientProviderProps,
} from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, ConversationListItem, Paginated } from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';
import { nextSessionEpoch } from '../lib/session-epoch.js';
import { chatKeys } from './chat-keys.js';
import { getMessageEnterKind, resetFeedEnterRegistry } from './feed-enter-motion.js';
import {
  applyForwardedMessages,
  resolveForwardScrollScope,
  useForwardMessages,
} from './forward-mutation.js';
import { stableMessageKey } from './message-key.js';
import { useScrollEndStore } from './scroll-end-store.js';
import { applySentMessage } from './ws-apply.js';

const CONV_ID = '11111111-1111-4111-8111-111111111111';
const SOURCE_ID = '22222222-2222-4222-8222-222222222222';
const ROOT_ID = '33333333-3333-4333-8333-333333333333';

/** Создаёт обёртку провайдера TanStack Query для тестирования хуков. */
const makeWrapper = (client: QueryClient) => {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(
      QueryClientProvider,
      { client } satisfies QueryClientProviderProps,
      children,
    );
  };
};

/** Формирует JSON-ответ для мока fetch. */
const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Создаёт тестовое сообщение с заданными переопределениями. */
function makeMsg(overrides: Partial<ChatMessage> = {}): ChatMessage {
  const id = overrides.id ?? crypto.randomUUID();
  return {
    id,
    conversationId: CONV_ID,
    seq: 1,
    clientMessageId: `cid-${id}`,
    author: { id: 'me', displayName: 'Я', avatarUrl: null },
    text: 'Текст',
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
    createdAt: '2026-12-21T10:00:00Z',
    ...overrides,
  };
}

/** Создаёт строку списка бесед для проверки типа и обновления превью. */
const makeConversation = (overrides: Partial<ConversationListItem> = {}) =>
  ({
    id: CONV_ID,
    type: 'direct',
    title: 'Собеседник',
    lastMessage: null,
    unreadCount: 0,
    myLastReadSeq: 0,
    membersCount: 2,
    membersPreview: [],
    ...overrides,
  }) as unknown as ConversationListItem;

/** Записывает список сообщений в кэш по заданному ключу. */
const seed = (client: QueryClient, key: readonly unknown[], items: ChatMessage[]) =>
  client.setQueryData<Paginated<ChatMessage>>(key, { items, nextCursor: null });

/** Читает список id сообщений из кэша. */
const cachedIds = (client: QueryClient, key: readonly unknown[]) =>
  (client.getQueryData<Paginated<ChatMessage>>(key)?.items ?? []).map((m) => m.id);

describe('useForwardMessages и порядок докрутки ленты', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    resetFeedEnterRegistry();
    useScrollEndStore.setState({ requests: {} });
    useAuthStore.setState({
      user: {
        id: 'me',
        email: 'me@example.com',
        displayName: 'Я Тест',
        avatarUrl: null,
        permissions: [],
        roles: [],
      } as never,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetFeedEnterRegistry();
  });

  it('синхронно вставляет пересланную пачку в кэш ДО запроса скролла и шлёт ровно один запрос', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const base = makeMsg({ id: 'm1', seq: 1 });
    seed(client, chatKeys.messages(CONV_ID), [base]);
    client.setQueryData<Paginated<ConversationListItem>>(chatKeys.conversations(), {
      items: [makeConversation({ lastMessage: base })],
      nextCursor: null,
    });

    const created = [
      makeMsg({ id: 'fwd-2', seq: 3, text: 'Копия 2' }),
      makeMsg({ id: 'fwd-1', seq: 2, text: 'Копия 1' }),
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
        init?.method === 'POST' ? jsonRes(created, 201) : jsonRes({ items: [], nextCursor: null }),
      ),
    );

    let idsAtScrollRequest: string[] = [];
    let requestCount = 0;
    const unsub = useScrollEndStore.subscribe((state) => {
      const req = state.requests[`conversation:${CONV_ID}`];
      if (!req) return;
      requestCount = req.nonce;
      idsAtScrollRequest = cachedIds(client, chatKeys.messages(CONV_ID));
    });

    const { result } = renderHook(() => useForwardMessages(), { wrapper: makeWrapper(client) });
    await act(async () => {
      await result.current.mutateAsync({
        targetId: CONV_ID,
        body: { sourceConversationId: SOURCE_ID, messageIds: ['s1', 's2'], threadRootId: null },
      });
    });
    unsub();

    expect(requestCount).toBe(1);
    expect(idsAtScrollRequest).toEqual(['m1', 'fwd-1', 'fwd-2']);
    const list = client.getQueryData<Paginated<ConversationListItem>>(chatKeys.conversations());
    expect(list?.items[0]?.lastMessage?.id).toBe('fwd-2');
  });

  it('определяет scope feed:<id> для канала проекта и уважает явный scrollScope', () => {
    const client = new QueryClient();
    client.setQueryData<Paginated<ConversationListItem>>(chatKeys.conversations(), {
      items: [makeConversation({ type: 'project_channel' })],
      nextCursor: null,
    });

    expect(resolveForwardScrollScope(client, CONV_ID, null)).toBe(`feed:${CONV_ID}`);
    expect(resolveForwardScrollScope(client, CONV_ID, ROOT_ID)).toBe(`thread:${ROOT_ID}`);
    expect(resolveForwardScrollScope(client, CONV_ID, null, 'custom:scope')).toBe('custom:scope');
  });

  it('при дыре по seq ждёт завершения рефеча сообщений и только потом запрашивает докрутку', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    seed(client, chatKeys.messages(CONV_ID), [makeMsg({ id: 'm1', seq: 1 })]);

    let resolveRefetch!: (res: Response) => void;
    const refetchPromise = new Promise<Response>((res) => {
      resolveRefetch = res;
    });
    const created = [makeMsg({ id: 'fwd-5', seq: 5, text: 'После дыры' })];
    const fullPage = [1, 2, 3, 4].map((n) => makeMsg({ id: `m${n}`, seq: n })).concat(created);

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'POST') return jsonRes(created, 201);
        if (String(input).includes(`/chat/conversations/${CONV_ID}/messages`))
          return refetchPromise;
        return jsonRes({ items: [], nextCursor: null });
      }),
    );

    const observer = new QueryObserver<Paginated<ChatMessage>>(client, {
      queryKey: chatKeys.messages(CONV_ID),
      staleTime: Infinity,
      queryFn: async () =>
        (await (
          await fetch(`/api/v1/chat/conversations/${CONV_ID}/messages?limit=100`)
        ).json()) as Paginated<ChatMessage>,
    });
    const unsubQuery = observer.subscribe(() => {});

    const { result } = renderHook(() => useForwardMessages(), { wrapper: makeWrapper(client) });
    await act(async () => {
      // Мутация НЕ блокируется ожиданием фонового рефеча ленты.
      await result.current.mutateAsync({
        targetId: CONV_ID,
        body: { sourceConversationId: SOURCE_ID, messageIds: ['s1'], threadRootId: null },
      });
    });

    expect(useScrollEndStore.getState().requests[`conversation:${CONV_ID}`]).toBeUndefined();

    await act(async () => {
      resolveRefetch(jsonRes({ items: fullPage, nextCursor: null }));
    });
    await waitFor(() =>
      expect(useScrollEndStore.getState().requests[`conversation:${CONV_ID}`]?.nonce).toBe(1),
    );

    expect(cachedIds(client, chatKeys.messages(CONV_ID))).toEqual([
      'm1',
      'm2',
      'm3',
      'm4',
      'fwd-5',
    ]);
    unsubQuery();
  });

  it('не запрашивает докрутку после рефеча, если во время ожидания сменилась эпоха сессии', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    seed(client, chatKeys.messages(CONV_ID), [makeMsg({ id: 'm1', seq: 1 })]);
    let resolveRefetch!: (res: Response) => void;
    const refetchPromise = new Promise<Response>((res) => {
      resolveRefetch = res;
    });
    const created = [makeMsg({ id: 'fwd-5', seq: 5 })];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'POST') return jsonRes(created, 201);
        if (String(input).includes(`/chat/conversations/${CONV_ID}/messages`))
          return refetchPromise;
        return jsonRes({ items: [], nextCursor: null });
      }),
    );
    const observer = new QueryObserver<Paginated<ChatMessage>>(client, {
      queryKey: chatKeys.messages(CONV_ID),
      staleTime: Infinity,
      queryFn: async () =>
        (await (
          await fetch(`/api/v1/chat/conversations/${CONV_ID}/messages?limit=100`)
        ).json()) as Paginated<ChatMessage>,
    });
    const unsubQuery = observer.subscribe(() => {});

    const { result } = renderHook(() => useForwardMessages(), { wrapper: makeWrapper(client) });
    await act(async () => {
      await result.current.mutateAsync({
        targetId: CONV_ID,
        body: { sourceConversationId: SOURCE_ID, messageIds: ['s1'], threadRootId: null },
      });
    });
    nextSessionEpoch();
    await act(async () => {
      resolveRefetch(jsonRes({ items: created, nextCursor: null }));
    });
    await Promise.resolve();
    expect(useScrollEndStore.getState().requests[`conversation:${CONV_ID}`]).toBeUndefined();
    unsubQuery();
  });

  it('обновляет тред и счётчик корня один раз, а WS-эхо не дублирует и не помечает своё сообщение как incoming', () => {
    const client = new QueryClient();
    const root = makeMsg({ id: ROOT_ID, seq: 1, threadRepliesCount: 0 });
    seed(client, chatKeys.messages(CONV_ID), [root]);
    seed(client, chatKeys.thread(CONV_ID, ROOT_ID), [root]);

    const reply1 = makeMsg({ id: 'r1', seq: 2, threadRootId: ROOT_ID });
    const reply2 = makeMsg({ id: 'r2', seq: 3, threadRootId: ROOT_ID });
    expect(applyForwardedMessages(client, CONV_ID, ROOT_ID, [reply1, reply2])).toEqual({
      needListRefetch: false,
      needThreadRefetch: false,
    });

    const listPage = client.getQueryData<Paginated<ChatMessage>>(chatKeys.messages(CONV_ID));
    expect(listPage?.items[0]?.threadRepliesCount).toBe(2);
    expect(cachedIds(client, chatKeys.messages(CONV_ID))).toEqual([ROOT_ID, 'r1', 'r2']);
    expect(cachedIds(client, chatKeys.thread(CONV_ID, ROOT_ID))).toEqual([ROOT_ID, 'r1', 'r2']);

    applySentMessage(client, { conversationId: CONV_ID, threadRootId: ROOT_ID, message: reply1 });
    expect(
      client.getQueryData<Paginated<ChatMessage>>(chatKeys.messages(CONV_ID))?.items[0]
        ?.threadRepliesCount,
    ).toBe(2);
    expect(getMessageEnterKind(stableMessageKey(reply1))).toBeNull();

    const ownNew = makeMsg({ id: 'own-4', seq: 4 });
    const otherNew = makeMsg({
      id: 'other-5',
      seq: 5,
      author: { id: 'other', displayName: 'Коллега', avatarUrl: null },
    });
    applySentMessage(client, { conversationId: CONV_ID, threadRootId: null, message: ownNew });
    applySentMessage(client, { conversationId: CONV_ID, threadRootId: null, message: otherNew });
    expect(getMessageEnterKind(stableMessageKey(ownNew))).toBeNull();
    expect(getMessageEnterKind(stableMessageKey(otherNew))).toBe('incoming');
  });

  it('при дыре только в открытом треде помечает точечный рефеч треда без рефеча ленты', () => {
    const client = new QueryClient();
    const root = makeMsg({ id: ROOT_ID, seq: 1 });
    seed(client, chatKeys.messages(CONV_ID), [
      root,
      makeMsg({ id: 'other-2', seq: 2 }),
      makeMsg({ id: 'other-3', seq: 3 }),
    ]);
    seed(client, chatKeys.thread(CONV_ID, ROOT_ID), [root]);

    const reply = makeMsg({ id: 'r4', seq: 4, threadRootId: ROOT_ID });
    expect(applyForwardedMessages(client, CONV_ID, ROOT_ID, [reply])).toEqual({
      needListRefetch: false,
      needThreadRefetch: true,
    });
    expect(cachedIds(client, chatKeys.messages(CONV_ID))).toEqual([
      ROOT_ID,
      'other-2',
      'other-3',
      'r4',
    ]);
    expect(cachedIds(client, chatKeys.thread(CONV_ID, ROOT_ID))).toEqual([ROOT_ID]);
  });
});
