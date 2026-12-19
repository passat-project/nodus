// @vitest-environment jsdom
import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConversationListItem, RealtimeEnvelope } from '@nodus/contracts';

import { resetRecentInvalidations } from '../api/task-invalidate.js';
import { useAuthStore } from '../auth-store.js';
import { chatKeys } from '../chat/chat-keys.js';
import { vaultKeys } from '../chat/vault-api.js';
import { createRealtimeInvalidator } from './socket-invalidation.js';

/**
 * Исключение из беседы (#1633): сбрасывается только удалённая беседа, а
 * соседние беседы (открытый чат, строки карточек, ленты) остаются в кэше.
 * Смена роли данные не обнуляет — только точечная инвалидация.
 */

const ME = '00000000-0000-4000-8000-0000000000a1';
const COLLEAGUE = '00000000-0000-4000-8000-0000000000a2';
const CONV = '00000000-0000-4000-8000-0000000000c1';
const NEIGHBOR = '00000000-0000-4000-8000-0000000000c2';
const PROJECT = '00000000-0000-4000-8000-0000000000p1';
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
    ts: '2026-12-17T00:00:00.000Z',
    ...(actorId ? { actorId } : {}),
  }) as RealtimeEnvelope;

const row = (id: string, extra: Partial<ConversationListItem> = {}) =>
  ({ id, ...extra }) as ConversationListItem;

const selectMe = () =>
  useAuthStore.setState({
    status: 'authenticated',
    accessToken: 't',
    user: { id: ME, email: 'me@nodus.by', displayName: 'Я', permissions: [] },
  });

describe('WS исключение из беседы (#1633)', () => {
  afterEach(() => {
    resetRecentInvalidations();
    useAuthStore.setState({ status: 'anonymous', accessToken: null, user: null });
    vi.useRealTimers();
  });

  it('меня исключили: только удалённая беседа сброшена, соседи не тронуты, инвалидация точечная', () => {
    selectMe();
    const client = new QueryClient();
    const pages = { items: [], nextCursor: null };
    const removed = row(CONV, {
      type: 'task',
      project: { id: PROJECT, code: null, name: 'П1', color: 'blue' },
    });
    for (const queryKey of [
      chatKeys.byTask('t1'),
      chatKeys.conversation(CONV),
      chatKeys.conversationLookup(CONV),
    ]) {
      client.setQueryData(queryKey, removed);
    }
    client.setQueryData(chatKeys.messages(CONV), pages);
    client.setQueryData(chatKeys.thread(CONV, 'root'), pages);
    client.setQueryData(chatKeys.pins(CONV), []);
    client.setQueryData(chatKeys.threadStates(CONV), []);
    client.setQueryData(chatKeys.members(CONV), []);
    client.setQueryData(chatKeys.lookup(CONV, ['m1']), { items: [] });
    client.setQueryData([...chatKeys.all, 'poll-voters', CONV, 'm1'], { items: [] });
    client.setQueryData(vaultKeys.counts(CONV), {
      media: 1,
      files: 1,
      audio: 0,
      links: 0,
    });
    client.setQueryData(vaultKeys.list(CONV, 'document', null), {
      pages: [{ items: [], nextCursor: null }],
      pageParams: [null],
    });
    client.setQueryData(chatKeys.conversations(), {
      items: [removed, row(NEIGHBOR)],
      nextCursor: null,
    });
    client.setQueryData(chatKeys.scoped('chats', undefined, false, false), {
      pages: [{ items: [removed, row(NEIGHBOR)], nextCursor: null }],
      pageParams: [null],
    });
    client.setQueryData(chatKeys.search('нодус'), {
      items: [removed, row(NEIGHBOR)],
      nextCursor: null,
    });
    client.setQueryData(chatKeys.projectConversations(PROJECT, 'task'), {
      pages: [{ items: [removed, row(NEIGHBOR)], nextCursor: null }],
      pageParams: [null],
    });
    const neighborKeys = [
      chatKeys.byTask('t2'),
      chatKeys.direct('u2'),
      chatKeys.conversation(NEIGHBOR),
      chatKeys.conversationLookup(NEIGHBOR),
    ];
    for (const queryKey of neighborKeys) client.setQueryData(queryKey, row(NEIGHBOR));
    client.setQueryData(chatKeys.messages(NEIGHBOR), pages);
    client.setQueryData(vaultKeys.counts(NEIGHBOR), {
      media: 2,
      files: 0,
      audio: 0,
      links: 0,
    });
    client.setQueryData(vaultKeys.list(NEIGHBOR, 'document', null), {
      pages: [{ items: [], nextCursor: null }],
      pageParams: [null],
    });

    const invalidateQueries = vi.spyOn(client, 'invalidateQueries');
    const resetQueries = vi.spyOn(client, 'resetQueries');
    const removeQueries = vi.spyOn(client, 'removeQueries');
    const invalidator = createRealtimeInvalidator(client);
    invalidator.handle(
      event('chat.member_removed', { conversationId: CONV, userId: ME }, COLLEAGUE),
    );

    for (const queryKey of [
      chatKeys.byTask('t1'),
      chatKeys.conversation(CONV),
      chatKeys.messages(CONV),
      chatKeys.thread(CONV, 'root'),
      chatKeys.pins(CONV),
      chatKeys.threadStates(CONV),
      chatKeys.members(CONV),
      chatKeys.lookup(CONV, ['m1']),
      [...chatKeys.all, 'poll-voters', CONV, 'm1'],
      vaultKeys.counts(CONV),
      vaultKeys.list(CONV, 'document', null),
    ]) {
      expect(client.getQueryData(queryKey)).toBeUndefined();
    }
    // Для `conversationLookup` кладём явный `null` (#1687, #1688), чтобы не запускать 5-страничный скан.
    expect(client.getQueryData(chatKeys.conversationLookup(CONV))).toBeNull();
    const idsOf = (items: readonly ConversationListItem[]) => items.map((item) => item.id);
    expect(
      idsOf(
        client.getQueryData<{ items: ConversationListItem[] }>(chatKeys.conversations())!.items,
      ),
    ).toEqual([NEIGHBOR]);
    expect(
      idsOf(
        client.getQueryData<{ pages: Array<{ items: ConversationListItem[] }> }>(
          chatKeys.scoped('chats', undefined, false, false),
        )!.pages[0]!.items,
      ),
    ).toEqual([NEIGHBOR]);
    expect(
      idsOf(
        client.getQueryData<{ items: ConversationListItem[] }>(chatKeys.search('нодус'))!.items,
      ),
    ).toEqual([NEIGHBOR]);
    expect(
      idsOf(
        client.getQueryData<{ pages: Array<{ items: ConversationListItem[] }> }>(
          chatKeys.projectConversations(PROJECT, 'task'),
        )!.pages[0]!.items,
      ),
    ).toEqual([NEIGHBOR]);

    for (const queryKey of neighborKeys) {
      expect(client.getQueryData(queryKey)).toEqual(row(NEIGHBOR));
    }
    expect(client.getQueryData(chatKeys.messages(NEIGHBOR))).toEqual(pages);
    expect(client.getQueryData(vaultKeys.counts(NEIGHBOR))).toEqual({
      media: 2,
      files: 0,
      audio: 0,
      links: 0,
    });
    expect(client.getQueryData(vaultKeys.list(NEIGHBOR, 'document', null))).toEqual({
      pages: [{ items: [], nextCursor: null }],
      pageParams: [null],
    });

    const resetKeys = resetQueries.mock.calls.map((c) =>
      key((c[0] as { queryKey: readonly unknown[] }).queryKey),
    );
    expect(resetKeys).not.toContain(LIST);
    for (const queryKey of [
      chatKeys.messages(CONV),
      chatKeys.pins(CONV),
      chatKeys.threadStates(CONV),
      chatKeys.members(CONV),
    ]) {
      expect(resetKeys).toContain(key(queryKey));
    }
    // Одиночные строки find-or-create снимаются через `removeQueries`, а `lookup` —
    // явным `null` (#1687, #1688), чтобы не пересоздать удалённый `direct` и не сканировать 5 страниц.
    const removedKeys = removeQueries.mock.calls.map((c) =>
      key((c[0] as { queryKey: readonly unknown[] }).queryKey),
    );
    expect(removedKeys).toContain(key(chatKeys.conversation(CONV)));
    expect(removedKeys).toContain(key(chatKeys.byTask('t1')));
    expect(resetKeys).not.toContain(key(chatKeys.conversationLookup(CONV)));
    for (const queryKey of [...neighborKeys, chatKeys.messages(NEIGHBOR)]) {
      expect(resetKeys).not.toContain(key(queryKey));
    }

    invalidator.flush();
    const listCalls = invalidateQueries.mock.calls.filter(
      (c) => key((c[0] as { queryKey: readonly unknown[] }).queryKey) === LIST,
    );
    expect(listCalls.length).toBeGreaterThan(0);
    expect(listCalls.every((c) => (c[0] as { exact?: boolean }).exact === true)).toBe(true);
    const invalidatedKeys = invalidateQueries.mock.calls.map((c) =>
      key((c[0] as { queryKey: readonly unknown[] }).queryKey),
    );
    for (const queryKey of [
      [...chatKeys.conversations(), 'scope'],
      [...chatKeys.conversations(), 'search'],
      chatKeys.unreadSummary(),
      chatKeys.projectsLists(),
      chatKeys.projectSpaceSummary(PROJECT),
      chatKeys.projectConversationsPrefix(PROJECT),
      chatKeys.projectFeed(PROJECT),
      chatKeys.projectNodesSummary(PROJECT),
    ]) {
      expect(invalidatedKeys).toContain(key(queryKey));
    }
    expect(invalidatedKeys).not.toContain(key(chatKeys.messages(NEIGHBOR)));
    invalidator.dispose();
  });

  it('смена роли не обнуляет данные; исключение другого не трогает мой кэш', () => {
    selectMe();
    const client = new QueryClient();
    const pages = { items: [], nextCursor: null };
    const rowKey = chatKeys.byTask('t1');
    client.setQueryData(rowKey, row(CONV));
    client.setQueryData(chatKeys.messages(CONV), pages);
    client.setQueryData(chatKeys.members(CONV), []);
    const invalidateQueries = vi.spyOn(client, 'invalidateQueries');
    const resetQueries = vi.spyOn(client, 'resetQueries');
    const invalidator = createRealtimeInvalidator(client);

    invalidator.handle(event('chat.member_role_changed', { conversationId: CONV, userId: ME }, ME));
    expect(resetQueries).not.toHaveBeenCalled();
    expect(client.getQueryData(rowKey)).toEqual(row(CONV));
    expect(client.getQueryData(chatKeys.messages(CONV))).toEqual(pages);
    invalidator.flush();
    const roleKeys = invalidateQueries.mock.calls.map((c) =>
      key((c[0] as { queryKey: readonly unknown[] }).queryKey),
    );
    expect(roleKeys).toContain(key(rowKey));
    expect(roleKeys).toContain(key(chatKeys.members(CONV)));
    expect(roleKeys).toContain(key(chatKeys.unreadSummary()));

    resetRecentInvalidations();
    vi.useFakeTimers();
    resetQueries.mockClear();
    invalidateQueries.mockClear();
    invalidator.handle(
      event('chat.member_removed', { conversationId: CONV, userId: COLLEAGUE }, ME),
    );
    vi.advanceTimersByTime(1_500);
    expect(resetQueries).not.toHaveBeenCalled();
    expect(client.getQueryData(rowKey)).toEqual(row(CONV));
    expect(client.getQueryData(chatKeys.messages(CONV))).toEqual(pages);
    expect(
      invalidateQueries.mock.calls.map((c) =>
        key((c[0] as { queryKey: readonly unknown[] }).queryKey),
      ),
    ).not.toContain(key(chatKeys.messages(CONV)));
    invalidator.dispose();
  });
});
