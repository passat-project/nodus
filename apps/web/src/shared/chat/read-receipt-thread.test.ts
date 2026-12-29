import { QueryClient, QueryObserver } from '@tanstack/react-query';
import type { ConversationListItem, Paginated, ReadConversationResult } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { chatKeys } from './chat-keys.js';
import { applyOwnReadEvent, applyReadReceipt } from './read-receipt-cache.js';

const CONV = '00000000-0000-4000-8000-000000000001';
const CHANNEL = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const THREAD = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

type RowOverrides = Partial<Omit<ConversationListItem, 'lastMessage'>> & { lastSeq?: number };

const b = (normal: number) => ({ urgent: 0, important: 0, normal, quiet: 0 });
const summary = (n: number) => ({ chats: b(n), projects: b(0), total: b(n) });
const receipt = (unreadCount: number, upToSeq: number): ReadConversationResult => ({
  upToSeq,
  lastSeq: upToSeq,
  unreadCount,
  unread: b(unreadCount),
});

/** Минимальная строка списка бесед для проверки квитанций треда и сводки. */
function row(id: string, extra: RowOverrides = {}): ConversationListItem {
  const unreadCount = extra.unreadCount ?? 0;
  return {
    id,
    type: 'project_channel',
    project: null,
    unreadCount,
    unread: extra.unread ?? b(unreadCount),
    myLastReadSeq: 5,
    snoozed: false,
    lastMessage: { seq: extra.lastSeq ?? 20 },
    ...extra,
    ...(extra.lastSeq !== undefined ? { lastMessage: { seq: extra.lastSeq } } : {}),
  } as ConversationListItem;
}

function clientWithList(item: ConversationListItem): QueryClient {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(chatKeys.conversations(), { items: [item], nextCursor: null });
  return client;
}

function listRow(client: QueryClient, id: string): ConversationListItem | undefined {
  return client
    .getQueryData<Paginated<ConversationListItem>>(chatKeys.conversations())
    ?.items.find((item) => item.id === id);
}

describe('applyReadReceipt / applyOwnReadEvent — треды канала и unreadSummary (#1677)', () => {
  it('квитанция треда канала не перезаписывает myLastReadSeq ленты и инвалидирует unreadSummary при нулевой дельте', async () => {
    const client = clientWithList(row(CHANNEL, { lastSeq: 5 }));
    // В сводке уже есть красный счётчик из ответа в треде, а в списке ещё 0 (ответ в тред не патчил список).
    client.setQueryData(chatKeys.unreadSummary(), {
      chats: { urgent: 0, important: 1, normal: 0, quiet: 0 },
      projects: { urgent: 0, important: 0, normal: 0, quiet: 0 },
      total: { urgent: 0, important: 1, normal: 0, quiet: 0 },
    });
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    await applyReadReceipt(client, CHANNEL, receipt(0, 18), { threadRootId: THREAD });

    expect(listRow(client, CHANNEL)?.myLastReadSeq).toBe(5);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: chatKeys.unreadSummary() });
  });

  it('WS-событие чтения треда канала не поднимает myLastReadSeq ленты и инвалидирует unreadSummary', () => {
    const client = clientWithList(row(CHANNEL, { lastSeq: 5 }));
    client.setQueryData(chatKeys.unreadSummary(), {
      chats: { urgent: 0, important: 1, normal: 0, quiet: 0 },
      projects: { urgent: 0, important: 0, normal: 0, quiet: 0 },
      total: { urgent: 0, important: 1, normal: 0, quiet: 0 },
    });
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    applyOwnReadEvent(client, {
      conversationId: CHANNEL,
      upToSeq: 18,
      lastSeq: 18,
      threadRootId: THREAD,
      unreadCount: 0,
      unread: b(0),
    });

    expect(listRow(client, CHANNEL)?.myLastReadSeq).toBe(5);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: chatKeys.unreadSummary() });
  });

  it('unread-summary не считается кэшем строк беседы при отмене/перезапросе', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const summaryFn = vi.fn(() => new Promise(() => undefined));
    client.setQueryData(chatKeys.unreadSummary(), summary(3));
    client.setQueryData(chatKeys.conversations(), {
      items: [row(CONV, { unreadCount: 3, unread: b(3) })],
      nextCursor: null,
    });
    const observer = new QueryObserver(client, {
      queryKey: chatKeys.unreadSummary(),
      queryFn: summaryFn,
    });
    const unsubscribe = observer.subscribe(() => undefined);

    await applyReadReceipt(client, CONV, receipt(0, 20));
    expect(summaryFn).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it('проектный канал с нулевой дельтой треда инвалидирует projectsLists и пространство проекта (#1677)', async () => {
    const PROJECT_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const client = clientWithList(
      row(CHANNEL, {
        project: { id: PROJECT_ID, name: 'Проект' } as ConversationListItem['project'],
        lastSeq: 5,
      }),
    );
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    await applyReadReceipt(client, CHANNEL, receipt(0, 18), { threadRootId: THREAD });

    expect(invalidate).toHaveBeenCalledWith({ queryKey: chatKeys.projectsLists() });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: chatKeys.unreadSummary() });
  });

  it('snoozed-канал при чтении треда снимает отметку и обновляет сводку как обычный (#1960)', async () => {
    const client = clientWithList(row(CHANNEL, { snoozed: true, lastSeq: 5 }));
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    await applyReadReceipt(client, CHANNEL, receipt(0, 18), { threadRootId: THREAD });

    expect(invalidate).toHaveBeenCalledWith({ queryKey: chatKeys.unreadSummary() });
    expect(listRow(client, CHANNEL)?.snoozed).toBe(false);
  });

  it('чтение треда не подавляет WS-эхо прочтения ленты канала (#1677)', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    await applyReadReceipt(client, CHANNEL, receipt(0, 18), { threadRootId: THREAD });
    invalidate.mockClear();

    applyOwnReadEvent(client, {
      conversationId: CHANNEL,
      upToSeq: 10,
      lastSeq: 10,
      threadRootId: null,
      unreadCount: 0,
      unread: b(0),
    });

    expect(invalidate).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: chatKeys.conversations(), exact: true }),
    );
  });

  it('не дублирует инвалидацию unreadSummary на собственное WS-эхо и пустую сводку (#1677)', async () => {
    const client = clientWithList(row(CHANNEL, { lastSeq: 5 }));
    client.setQueryData(chatKeys.unreadSummary(), summary(0));
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    // Пустая сводка при нулевой дельте — никаких лишних запросов.
    await applyReadReceipt(client, CHANNEL, receipt(0, 18), { threadRootId: THREAD });
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: chatKeys.unreadSummary() });

    // Даже при ненулевой сводке повторное собственное WS-эхо в окне 3 с подавляется.
    client.setQueryData(chatKeys.unreadSummary(), {
      chats: { urgent: 0, important: 1, normal: 0, quiet: 0 },
      projects: { urgent: 0, important: 0, normal: 0, quiet: 0 },
      total: { urgent: 0, important: 1, normal: 0, quiet: 0 },
    });
    applyOwnReadEvent(client, {
      conversationId: CHANNEL,
      upToSeq: 18,
      lastSeq: 18,
      threadRootId: THREAD,
      unreadCount: 0,
      unread: b(0),
    });
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: chatKeys.unreadSummary() });
  });
});
