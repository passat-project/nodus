import { QueryClient, QueryObserver } from '@tanstack/react-query';
import {
  EMPTY_UNREAD_BUCKETS,
  NO_PROJECT_SPACE_ID,
  type ConversationListItem,
  type Paginated,
} from '@nodus/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { chatKeys } from './chat-keys.js';
import {
  invalidateActiveUnreadOnlyQueries,
  syncUnreadOnlyConversationCaches,
} from './unread-filter-cache.js';

const b = (normal: number) => ({ ...EMPTY_UNREAD_BUCKETS, normal });
const SUMMARY = { chats: b(0), projects: b(0), total: b(0) };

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

describe('syncUnreadOnlyConversationCaches (#2000)', () => {
  it('добавляет новое входящее в активный scoped-кэш «Новые» и обновляет существующую строку', () => {
    const client = new QueryClient();
    const key = chatKeys.scoped('chats', undefined, false, true);
    client.setQueryData(key, infinite());
    client.setQueryData(chatKeys.unreadSummary(), SUMMARY);

    const incoming = conv('c-1', { unreadCount: 1, unread: b(1) });
    syncUnreadOnlyConversationCaches(client, incoming);
    expect(itemsOf(client, key)).toEqual([incoming]);

    const updated = conv('c-1', { unreadCount: 2, unread: b(2) });
    syncUnreadOnlyConversationCaches(client, updated);
    expect(itemsOf(client, key)).toEqual([updated]);
  });

  it('убирает строку из «Новые» при нуле непрочитанных и при этом не вставляет чужие scope', () => {
    const client = new QueryClient();
    const chatsKey = chatKeys.scoped('chats', undefined, false, true);
    const tasksKey = chatKeys.scoped('tasks', undefined, false, true);
    client.setQueryData(chatsKey, infinite(conv('c-1', { unreadCount: 1, unread: b(1) })));
    client.setQueryData(tasksKey, infinite());

    const read = conv('c-1', { unreadCount: 0, unread: b(0) });
    syncUnreadOnlyConversationCaches(client, read, { insert: false });
    expect(itemsOf(client, chatsKey)).toEqual([]);

    const task = conv('t-1', { type: 'task', unreadCount: 1, unread: b(1) });
    syncUnreadOnlyConversationCaches(client, task);
    expect(itemsOf(client, tasksKey)).toEqual([task]);
    expect(itemsOf(client, chatsKey)).toEqual([]);
  });

  it('не добавляет snoozed/hidden и закрытые сущности с одними тихими', () => {
    const client = new QueryClient();
    const key = chatKeys.scoped('chats', undefined, false, true);
    client.setQueryData(key, infinite());
    syncUnreadOnlyConversationCaches(
      client,
      conv('c-snoozed', { snoozed: true, unreadCount: 1, unread: b(1) }),
    );
    syncUnreadOnlyConversationCaches(
      client,
      conv('c-hidden', { hidden: true, unreadCount: 1, unread: b(1) }),
    );
    expect(itemsOf(client, key)).toEqual([]);

    const tasksKey = chatKeys.scoped('tasks', undefined, false, true);
    const tasksClosed = chatKeys.scoped('tasks', undefined, true, true);
    client.setQueryData(tasksKey, infinite());
    client.setQueryData(tasksClosed, infinite());
    const closedQuiet = conv('t-closed', {
      type: 'task',
      entityClosed: true,
      unreadCount: 1,
      unread: { ...EMPTY_UNREAD_BUCKETS, quiet: 1 },
    });
    syncUnreadOnlyConversationCaches(client, closedQuiet);
    expect(itemsOf(client, tasksKey)).toEqual([]);
    expect(itemsOf(client, tasksClosed)).toEqual([closedQuiet]);
  });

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
    syncUnreadOnlyConversationCaches(client, projectTask);
    expect(itemsOf(client, projectKey)).toEqual([projectTask]);
    expect(invalidate).not.toHaveBeenCalled();
    await flushInvalidations();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: projectsKey, exact: true });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: noProjectKey, exact: true });

    const read = { ...projectTask, unreadCount: 0, unread: b(0) };
    syncUnreadOnlyConversationCaches(client, read, { insert: false });
    expect(itemsOf(client, projectKey)).toEqual([]);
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
    syncUnreadOnlyConversationCaches(client, noProjectTask);
    await flushInvalidations();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: projectsKey, exact: true });
    expect(itemsOf(client, noProjectKey)).toEqual([noProjectTask]);
  });

  it('наблюдательская задача открытого проекта в «Без проекта» убирается из «Новые» при прочтении', () => {
    const client = new QueryClient();
    const noProjectKey = chatKeys.projectConversations(
      NO_PROJECT_SPACE_ID,
      'task',
      undefined,
      false,
      true,
    );
    const observerTask = conv('task-observer', {
      type: 'task',
      project: { id: 'open-proj', name: 'Открытый', code: null, color: 'sky' },
      unreadCount: 1,
      unread: b(1),
    });
    client.setQueryData(noProjectKey, infinite(observerTask));

    syncUnreadOnlyConversationCaches(
      client,
      { ...observerTask, unreadCount: 0, unread: b(0) },
      { insert: false },
    );

    expect(itemsOf(client, noProjectKey)).toEqual([]);
  });

  it('задача проекта без строки в «Без проекта» не патчит этот список, а переспрашивает', async () => {
    vi.useFakeTimers();
    const client = new QueryClient();
    const noProjectKey = chatKeys.projectConversations(
      NO_PROJECT_SPACE_ID,
      'task',
      undefined,
      false,
      true,
    );
    client.setQueryData(noProjectKey, infinite());
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    syncUnreadOnlyConversationCaches(
      client,
      conv('task-project', {
        type: 'task',
        project: { id: 'proj-1', name: 'Проект', code: null, color: 'blue' },
        unreadCount: 1,
        unread: b(1),
      }),
    );
    await flushInvalidations();

    expect(invalidate).toHaveBeenCalledWith({ queryKey: noProjectKey, exact: true });
  });

  it('отложенный переспрос пропускается, если данные ключа уже обновились другим путём', async () => {
    vi.useFakeTimers();
    const client = new QueryClient();
    const searchKey = chatKeys.scoped('chats', 'кровля', false, true);
    client.setQueryData(searchKey, infinite());
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    syncUnreadOnlyConversationCaches(client, conv('c-1', { unreadCount: 1, unread: b(1) }));
    vi.advanceTimersByTime(50);
    client.setQueryData(searchKey, infinite(conv('fresh', { unreadCount: 1, unread: b(1) })));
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

  it('входящее в строку со второй страницы обновляет её на месте без дубля', () => {
    const client = new QueryClient();
    const key = chatKeys.scoped('chats', undefined, false, true);
    const first = conv('c-1', { unreadCount: 1, unread: b(1) });
    const second = conv('c-2', { unreadCount: 1, unread: b(1) });
    client.setQueryData(key, {
      pages: [
        { items: [first], nextCursor: 'next' },
        { items: [second], nextCursor: null },
      ],
      pageParams: [null, 'next'],
    });

    const updated = conv('c-2', { unreadCount: 2, unread: b(2) });
    syncUnreadOnlyConversationCaches(client, updated);

    expect(itemsOf(client, key).map((item) => item.id)).toEqual(['c-1', 'c-2']);
    expect(itemsOf(client, key)[1]).toEqual(updated);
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

  it('Paginated-кэш без страниц не ломает синхронизацию', () => {
    const client = new QueryClient();
    const key = chatKeys.scoped('chats', undefined, false, true);
    const data: Paginated<ConversationListItem> = { items: [], nextCursor: null };
    client.setQueryData(key, data);
    expect(() =>
      syncUnreadOnlyConversationCaches(client, conv('c-1', { unreadCount: 1, unread: b(1) })),
    ).not.toThrow();
    expect(client.getQueryData(key)).toEqual(data);
  });
});
