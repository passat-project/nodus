import { QueryClient } from '@tanstack/react-query';
import {
  EMPTY_UNREAD_BUCKETS,
  NO_PROJECT_SPACE_ID,
  type ConversationListItem,
  type Paginated,
} from '@nodus/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { chatKeys } from './chat-keys.js';
import { syncUnreadOnlyConversationCaches } from './unread-filter-cache.js';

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

  it('не добавляет hidden и закрытые сущности с одними тихими, а snoozed не подавляет (#1960)', () => {
    const client = new QueryClient();
    const key = chatKeys.scoped('chats', undefined, false, true);
    client.setQueryData(key, infinite());
    syncUnreadOnlyConversationCaches(
      client,
      conv('c-hidden', { hidden: true, unreadCount: 1, unread: b(1) }),
    );
    expect(itemsOf(client, key)).toEqual([]);
    const snoozed = conv('c-snoozed', { snoozed: true, unreadCount: 1, unread: b(1) });
    syncUnreadOnlyConversationCaches(client, snoozed);
    expect(itemsOf(client, key)).toEqual([snoozed]);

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
