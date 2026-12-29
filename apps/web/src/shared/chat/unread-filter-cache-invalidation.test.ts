import { QueryClient, QueryObserver } from '@tanstack/react-query';
import {
  EMPTY_UNREAD_BUCKETS,
  NO_PROJECT_SPACE_ID,
  type ConversationListItem,
} from '@nodus/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { chatKeys } from './chat-keys.js';
import {
  invalidateActiveUnreadOnlyQueries,
  syncUnreadOnlyConversationCaches,
} from './unread-filter-cache.js';

const b = (normal: number) => ({ ...EMPTY_UNREAD_BUCKETS, normal });

afterEach(() => {
  vi.useRealTimers();
});

async function flushInvalidations(): Promise<void> {
  await vi.advanceTimersByTimeAsync(1_000);
}

function conv(id: string, overrides: Partial<ConversationListItem> = {}): ConversationListItem {
  return {
    id,
    type: 'group',
    title: id,
    avatarUrl: null,
    myRole: 'member',
    permissions: {
      changeInfo: 'admin',
      addMembers: 'member',
      removeMembers: 'admin',
      post: 'member',
      manageSettings: 'owner',
    },
    draft: null,
    visibility: null,
    description: null,
    project: null,
    task: null,
    letter: null,
    membersPreview: [],
    membersCount: 2,
    lastMessage: null,
    lastActivityAt: null,
    unreadCount: 0,
    unread: { ...EMPTY_UNREAD_BUCKETS },
    myLastReadSeq: 0,
    pinned: false,
    muted: false,
    snoozed: false,
    ...overrides,
  } as ConversationListItem;
}

function infinite(...items: ConversationListItem[]) {
  return { pages: [{ items, nextCursor: null }], pageParams: [null] };
}

function itemsOf(client: QueryClient, key: readonly unknown[]): ConversationListItem[] {
  const data = client.getQueryData<{
    pages: Array<{ items: ConversationListItem[] }>;
  }>(key);
  return data?.pages.flatMap((page) => page.items) ?? [];
}

describe('syncUnreadOnlyConversationCaches — переспросы (#2000)', () => {
  it('при активном поиске коалесцированно инвалидирует ключ вместо угадывания', async () => {
    vi.useFakeTimers();
    const client = new QueryClient();
    const searchKey = chatKeys.scoped('chats', 'кровля', false, true);
    client.setQueryData(searchKey, infinite());
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    syncUnreadOnlyConversationCaches(client, conv('c-1', { unreadCount: 1, unread: b(1) }));
    expect(invalidate).not.toHaveBeenCalled();
    syncUnreadOnlyConversationCaches(client, conv('c-2', { unreadCount: 1, unread: b(1) }));
    await flushInvalidations();

    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: searchKey, exact: true });
    expect(itemsOf(client, searchKey)).toEqual([]);
  });

  it('кэш задач проекта патчит строку, а список проектов переспрашивает коалесцированно', async () => {
    vi.useFakeTimers();
    const client = new QueryClient();
    const projectId = 'proj-1';
    const projectKey = chatKeys.projectConversations(projectId, 'task', undefined, false, true);
    const noProjectKey = chatKeys.projectConversations(
      NO_PROJECT_SPACE_ID,
      'task',
      undefined,
      false,
      true,
    );
    const projectsKey = chatKeys.projects(undefined, false, true);
    client.setQueryData(projectKey, infinite());
    client.setQueryData(noProjectKey, infinite());
    client.setQueryData(projectsKey, infinite());
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    const projectTask = conv('task-1', {
      type: 'task',
      project: { id: projectId, name: 'Проект', code: null, color: 'blue' },
      unreadCount: 1,
      unread: b(1),
    });
    client.setQueryData(projectKey, infinite(projectTask));
    const updated = { ...projectTask, unreadCount: 2, unread: b(2) };
    syncUnreadOnlyConversationCaches(client, updated);
    expect(itemsOf(client, projectKey)).toEqual([updated]);
    expect(invalidate).not.toHaveBeenCalled();
    await flushInvalidations();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: projectsKey, exact: true });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: noProjectKey, exact: true });

    const read = { ...projectTask, unreadCount: 0, unread: b(0) };
    syncUnreadOnlyConversationCaches(client, read, { insert: false });
    expect(itemsOf(client, projectKey)).toEqual([]);
  });

  it('новая задача в проектном фильтре не вставляется локально, а переспрашивается', async () => {
    vi.useFakeTimers();
    const client = new QueryClient();
    const projectKey = chatKeys.projectConversations('proj-1', 'task', undefined, false, true);
    client.setQueryData(projectKey, infinite());
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    const newTask = conv('task-new', {
      type: 'task',
      project: { id: 'proj-1', name: 'Проект', code: null, color: 'blue' },
      unreadCount: 1,
      unread: b(1),
    });
    syncUnreadOnlyConversationCaches(client, newTask);
    expect(itemsOf(client, projectKey)).toEqual([]);
    await flushInvalidations();

    expect(invalidate).toHaveBeenCalledWith({ queryKey: projectKey, exact: true });
  });

  it('прямая беседа не дёргает список проектов; задача «Без проекта» патчит его список', async () => {
    vi.useFakeTimers();
    const client = new QueryClient();
    const projectsKey = chatKeys.projects(undefined, false, true);
    const noProjectKey = chatKeys.projectConversations(
      NO_PROJECT_SPACE_ID,
      'task',
      undefined,
      false,
      true,
    );
    client.setQueryData(projectsKey, infinite());
    client.setQueryData(noProjectKey, infinite());
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    syncUnreadOnlyConversationCaches(
      client,
      conv('d-1', { type: 'direct', unreadCount: 1, unread: b(1) }),
    );
    await flushInvalidations();
    expect(invalidate).not.toHaveBeenCalled();

    const noProjectTask = conv('task-no-project', {
      type: 'task',
      project: null,
      unreadCount: 1,
      unread: b(1),
    });
    client.setQueryData(noProjectKey, infinite(noProjectTask));
    const updated = { ...noProjectTask, unreadCount: 2, unread: b(2) };
    syncUnreadOnlyConversationCaches(client, updated);
    await flushInvalidations();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: projectsKey, exact: true });
    expect(itemsOf(client, noProjectKey)).toEqual([updated]);
  });

  it('локальный патч не отменяет отложенный переспрос «Новые»', async () => {
    vi.useFakeTimers();
    const client = new QueryClient();
    const searchKey = chatKeys.scoped('chats', 'кровля', false, true);
    client.setQueryData(searchKey, infinite());
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    syncUnreadOnlyConversationCaches(client, conv('c-1', { unreadCount: 1, unread: b(1) }));
    vi.advanceTimersByTime(50);
    client.setQueryData(searchKey, infinite(conv('fresh', { unreadCount: 1, unread: b(1) })));
    await flushInvalidations();

    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it('отложенный переспрос пропускается, если по ключу завершился реальный fetch', async () => {
    vi.useFakeTimers();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const searchKey = chatKeys.scoped('chats', 'кровля', false, true);
    client.setQueryData(searchKey, infinite());
    const query = client.getQueryCache().find({ queryKey: searchKey, exact: true });
    expect(query).toBeDefined();
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    syncUnreadOnlyConversationCaches(client, conv('c-1', { unreadCount: 1, unread: b(1) }));
    await query!.fetch({
      queryFn: async () => infinite(conv('fresh', { unreadCount: 1, unread: b(1) })),
    });
    await flushInvalidations();

    expect(invalidate).not.toHaveBeenCalled();
  });

  it('invalidateActiveUnreadOnlyQueries переспрашивает только отфильтрованные ключи', async () => {
    vi.useFakeTimers();
    const client = new QueryClient();
    const filtered = chatKeys.scoped('chats', undefined, false, true);
    const plain = chatKeys.scoped('chats');
    client.setQueryData(filtered, infinite());
    client.setQueryData(plain, infinite());
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    invalidateActiveUnreadOnlyQueries(client);
    await flushInvalidations();

    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: filtered, exact: true });
  });

  it('летящий рефетч «Новые»: строка видна сразу, а после ответа список переспрашивается', async () => {
    vi.useFakeTimers();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const key = chatKeys.scoped('chats', undefined, false, true);
    const existing = conv('c-1', { unreadCount: 1, unread: b(1) });
    const incoming = conv('c-2', { unreadCount: 1, unread: b(1) });
    client.setQueryData(key, infinite(existing));
    let releaseStale: (value: unknown) => void = () => undefined;
    const queryFn = vi.fn<() => Promise<unknown>>(
      () =>
        new Promise((resolve) => {
          releaseStale = resolve;
        }),
    );
    const observer = new QueryObserver(client, { queryKey: key, queryFn });
    const unsubscribe = observer.subscribe(() => undefined);
    expect(client.getQueryState(key)?.fetchStatus).toBe('fetching');

    syncUnreadOnlyConversationCaches(client, incoming);
    expect(itemsOf(client, key).map((item) => item.id)).toContain('c-2');

    // Отставший ответ перезатёр кэш — отложенный переспрос возвращает свежий список.
    releaseStale(infinite(existing));
    await Promise.resolve();
    await Promise.resolve();
    queryFn.mockResolvedValueOnce(infinite(existing, incoming));
    await flushInvalidations();

    expect(queryFn).toHaveBeenCalledTimes(2);
    expect(itemsOf(client, key).map((item) => item.id)).toEqual(['c-1', 'c-2']);
    unsubscribe();
  });

  it('первичная загрузка «Новые» без data: после завершения запроса переспрашивает список', async () => {
    vi.useFakeTimers();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const key = chatKeys.scoped('chats', undefined, false, true);
    const incoming = conv('c-1', { unreadCount: 1, unread: b(1) });
    let releaseStale: (value: unknown) => void = () => undefined;
    const queryFn = vi.fn<() => Promise<unknown>>(
      () =>
        new Promise((resolve) => {
          releaseStale = resolve;
        }),
    );
    const observer = new QueryObserver(client, { queryKey: key, queryFn });
    const unsubscribe = observer.subscribe(() => undefined);
    expect(client.getQueryData(key)).toBeUndefined();

    syncUnreadOnlyConversationCaches(client, incoming);
    expect(itemsOf(client, key)).toEqual([]);

    releaseStale(infinite());
    await Promise.resolve();
    await Promise.resolve();
    queryFn.mockResolvedValueOnce(infinite(incoming));
    await flushInvalidations();

    expect(queryFn).toHaveBeenCalledTimes(2);
    expect(itemsOf(client, key)).toEqual([incoming]);
    unsubscribe();
  });
});
