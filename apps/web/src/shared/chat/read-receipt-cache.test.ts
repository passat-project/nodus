// @vitest-environment jsdom
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import type {
  ChatUnreadSummary,
  ConversationListItem,
  Paginated,
  ReadConversationResult,
  UnreadBuckets,
} from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { chatKeys } from './chat-keys.js';
import { applyOwnReadEvent, applyReadReceipt } from './read-receipt-cache.js';

/**
 * Подтверждение квитанции просмотров в кэше (#1127): число непрочитанного
 * пишет только сервер — клиент применяет остаток из ответа POST /read.
 */

const CONV = '00000000-0000-4000-8000-0000000000c1';
const OTHER = '00000000-0000-4000-8000-0000000000c2';

type RowOverrides = Partial<Omit<ConversationListItem, 'lastMessage'>> & { lastSeq?: number };

const b = (normal: number): UnreadBuckets => ({ urgent: 0, important: 0, normal, quiet: 0 });

const summary = (chats = 0, projects = 0): ChatUnreadSummary => ({
  chats: b(chats),
  projects: b(projects),
  total: b(chats + projects),
});

/** Строка списка бесед; lastSeq — seq последнего сообщения (остальное DTO не важно). */
const row = (id: string, extra: RowOverrides = {}): ConversationListItem => {
  const unreadCount = extra.unreadCount ?? 8;
  return {
    id,
    type: 'direct',
    project: null,
    unreadCount,
    unread: extra.unread ?? b(unreadCount),
    myLastReadSeq: 10,
    snoozed: false,
    lastMessage: { seq: 20 },
    ...extra,
    ...(extra.lastSeq !== undefined ? { lastMessage: { seq: extra.lastSeq } } : {}),
  } as ConversationListItem;
};

const receipt = (unreadCount: number, upToSeq: number, lastSeq = 20): ReadConversationResult => ({
  upToSeq,
  lastSeq,
  unreadCount,
  unread: b(unreadCount),
});

const listRows = (client: QueryClient): ConversationListItem[] =>
  client.getQueryData<Paginated<ConversationListItem>>(chatKeys.conversations())?.items ?? [];

const listRow = (client: QueryClient, id = CONV): ConversationListItem | undefined =>
  listRows(client).find((item) => item.id === id);

function clientWithList(...items: ConversationListItem[]) {
  const client = new QueryClient();
  client.setQueryData(chatKeys.conversations(), { items, nextCursor: null });
  return client;
}

describe('applyReadReceipt — число непрочитанного из ответа сервера (#1127)', () => {
  it('видел часть истории — остаток из ответа, а не слепой ноль; сводка — точной разницей', async () => {
    const client = clientWithList(row(CONV), row(OTHER));
    client.setQueryData(chatKeys.unreadSummary(), summary(16));

    await applyReadReceipt(client, CONV, receipt(4, 16));

    expect(listRow(client)).toMatchObject({ unreadCount: 4, myLastReadSeq: 16 });
    expect(listRow(client, OTHER)).toMatchObject({ unreadCount: 8, myLastReadSeq: 10 });
    expect(client.getQueryData(chatKeys.unreadSummary())).toEqual(summary(12));
  });

  it('докрутил до конца — ноль', async () => {
    const client = clientWithList(row(CONV));
    client.setQueryData(chatKeys.unreadSummary(), summary(8));

    await applyReadReceipt(client, CONV, receipt(0, 20));

    expect(listRow(client)).toMatchObject({ unreadCount: 0, myLastReadSeq: 20 });
    expect(client.getQueryData(chatKeys.unreadSummary())).toEqual(summary(0));
  });

  it('новые сообщения ниже вьюпорта остаются в счётчике (число больше нуля при неполной прокрутке)', async () => {
    const client = clientWithList(row(CONV, { unreadCount: 8 }));

    await applyReadReceipt(client, CONV, receipt(3, 15));

    expect(listRow(client)?.unreadCount).toBe(3);
  });

  it('копия, знающая сообщения новее квитанции, числом не правится — отметка чтения двигается', async () => {
    const client = clientWithList(row(CONV, { unreadCount: 9, lastSeq: 25 }));

    await applyReadReceipt(client, CONV, receipt(4, 16, 20));

    expect(listRow(client)).toMatchObject({ unreadCount: 9, myLastReadSeq: 16 });
  });

  it('отставшая квитанция (в кэше более поздняя отметка) не применяется', async () => {
    const client = clientWithList(row(CONV, { unreadCount: 2, myLastReadSeq: 18 }));
    client.setQueryData(chatKeys.unreadSummary(), summary(2));

    await applyReadReceipt(client, CONV, receipt(0, 16));

    expect(listRow(client)).toMatchObject({ unreadCount: 2, myLastReadSeq: 18 });
    expect(client.getQueryData(chatKeys.unreadSummary())).toEqual(summary(2));
  });

  it('правятся все копии строки: список, вкладка, одиночная строка карточки', async () => {
    const client = clientWithList(row(CONV));
    client.setQueryData(chatKeys.scoped('chats'), {
      pages: [{ items: [row(OTHER), row(CONV)], nextCursor: null }],
      pageParams: [null],
    });
    client.setQueryData(chatKeys.byTask('t-1'), row(CONV));

    await applyReadReceipt(client, CONV, receipt(4, 16));

    const expected = { unreadCount: 4, myLastReadSeq: 16 };
    expect(listRow(client)).toMatchObject(expected);
    expect(
      client
        .getQueryData<{ pages: { items: ConversationListItem[] }[] }>(chatKeys.scoped('chats'))
        ?.pages[0]?.items.map((item) => item.unreadCount),
    ).toEqual([8, 4]);
    expect(client.getQueryData(chatKeys.byTask('t-1'))).toMatchObject(expected);
  });

  it('сущность (беседа задачи) вычитается из projects, snoozed-беседа сводку не трогает', async () => {
    const task = clientWithList(row(OTHER, { type: 'task' }));
    task.setQueryData(chatKeys.unreadSummary(), summary(0, 8));
    await applyReadReceipt(task, OTHER, receipt(2, 16));
    expect(task.getQueryData(chatKeys.unreadSummary())).toEqual(summary(0, 2));

    const snoozed = clientWithList(row(CONV, { snoozed: true }));
    snoozed.setQueryData(chatKeys.unreadSummary(), summary(0));
    await applyReadReceipt(snoozed, CONV, receipt(0, 20));
    expect(snoozed.getQueryData(chatKeys.unreadSummary())).toEqual(summary(0));
  });

  it('строки нет в кэше — переспрашиваются сводка и кэш проектов (#1511)', async () => {
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    await applyReadReceipt(client, CONV, receipt(0, 20));

    expect(invalidate).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: chatKeys.unreadSummary() }),
    );
    expect(invalidate).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: chatKeys.projectsLists() }),
    );
  });

  it('патчит строку задачи в кэше ProjectSpace (projectConversations) без фолбэк-инвалидации всего куста (#1511)', async () => {
    const client = new QueryClient();
    const projId = '00000000-0000-4000-8000-000000000077';
    client.setQueryData(chatKeys.projectConversations(projId, 'task'), {
      pages: [
        {
          items: [
            row(CONV, {
              type: 'task',
              project: { id: projId, name: 'П', code: null, color: 'blue' },
            }),
          ],
          nextCursor: null,
        },
      ],
      pageParams: [null],
    });
    client.setQueryData(chatKeys.unreadSummary(), summary(0, 8));
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    await applyReadReceipt(client, CONV, receipt(0, 20));
    expect(client.getQueryData(chatKeys.unreadSummary())).toEqual(summary(0, 0));
    expect(invalidate).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: chatKeys.projectsLists() }),
    );
    expect(invalidate).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: chatKeys.projectSpaceSummary(projId) }),
    );
    expect(invalidate).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: chatKeys.projectFeed(projId) }),
    );
    expect(invalidate).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: chatKeys.projectNodesSummary(projId) }),
    );
    // Повторное собственное WS-эхо для того же upToSeq не вызывает повторный фолбэк-рефетч.
    const emptyClient = new QueryClient();
    await applyReadReceipt(emptyClient, CONV, receipt(0, 20));
    const echoInv = vi.spyOn(emptyClient, 'invalidateQueries');
    applyOwnReadEvent(emptyClient, {
      conversationId: CONV,
      upToSeq: 20,
      unreadCount: 0,
      unread: b(0),
    });
    expect(echoInv).not.toHaveBeenCalled();
  });

  it('без летящих запросов перезапросов нет', async () => {
    const client = clientWithList(row(CONV));
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const refetch = vi.spyOn(client, 'refetchQueries');

    await applyReadReceipt(client, CONV, receipt(4, 16));

    expect(invalidate).not.toHaveBeenCalled();
    expect(refetch).not.toHaveBeenCalled();
  });
});

describe('applyOwnReadEvent — прочтение на другом устройстве (#771)', () => {
  it('дочитал до конца: бейдж/сводка гасятся точной разницей', () => {
    const client = clientWithList(row(CONV), row(OTHER));
    client.setQueryData(chatKeys.unreadSummary(), summary(16));

    applyOwnReadEvent(client, { conversationId: CONV, upToSeq: 20, unreadCount: 0, unread: b(0) });

    expect(listRow(client)).toMatchObject({ unreadCount: 0, myLastReadSeq: 20 });
    expect(listRow(client, OTHER)).toMatchObject({ unreadCount: 8, myLastReadSeq: 10 });
    expect(client.getQueryData(chatKeys.unreadSummary())).toEqual(summary(8));
  });

  it('частичное прочтение (upToSeq < lastSeq): применяет остаток, если кэш не знает новее lastSeq', () => {
    const client = clientWithList(row(CONV, { unreadCount: 8, lastSeq: 20 }), row(OTHER));
    client.setQueryData(chatKeys.unreadSummary(), summary(16));

    applyOwnReadEvent(client, {
      conversationId: CONV,
      upToSeq: 16,
      lastSeq: 20,
      unreadCount: 4,
      unread: b(4),
    });

    expect(listRow(client)).toMatchObject({ unreadCount: 4, myLastReadSeq: 16 });
    expect(client.getQueryData(chatKeys.unreadSummary())).toEqual(summary(12));
  });

  it('в кэше есть сообщения новее lastSeq — счётчик не гасим, отметка двигается, список переспрашивается', () => {
    const client = clientWithList(row(CONV, { unreadCount: 9, lastSeq: 25 }));
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    applyOwnReadEvent(client, { conversationId: CONV, upToSeq: 16, lastSeq: 20, unreadCount: 4 });

    expect(listRow(client)).toMatchObject({ unreadCount: 9, myLastReadSeq: 16 });
    // Число из события отстало от кэша — точечно переспрашиваем списки бесед без сноса find-or-create (#1051).
    expect(invalidate).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: chatKeys.conversations(), exact: true }),
    );
  });

  it('без unreadCount в событии двигаем только курсор, список и сводку перечитываем', () => {
    const client = clientWithList(row(CONV));
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    applyOwnReadEvent(client, { conversationId: CONV, upToSeq: 16 });

    expect(listRow(client)).toMatchObject({ unreadCount: 8, myLastReadSeq: 16 });
    expect(invalidate).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: chatKeys.conversations(), exact: true }),
    );
  });

  it('летящий список отменяется и переспрашивается — старый ответ не ложится (#771)', async () => {
    const stale = { items: [row(CONV)], nextCursor: null };
    const fresh = { items: [row(CONV, { unreadCount: 0, myLastReadSeq: 20 })], nextCursor: null };
    let releaseStale: (value: Paginated<ConversationListItem>) => void = () => undefined;
    const queryFn = vi.fn<() => Promise<Paginated<ConversationListItem>>>(
      () =>
        new Promise<Paginated<ConversationListItem>>((resolve) => {
          releaseStale = resolve;
        }),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(chatKeys.conversations(), stale);
    const observer = new QueryObserver(client, { queryKey: chatKeys.conversations(), queryFn });
    const unsubscribe = observer.subscribe(() => undefined);

    applyOwnReadEvent(client, { conversationId: CONV, upToSeq: 20, unreadCount: 0, unread: b(0) });
    queryFn.mockImplementation(() => Promise.resolve(fresh));
    await vi.waitFor(() => expect(queryFn).toHaveBeenCalledTimes(2));

    releaseStale(stale);
    await Promise.resolve();
    expect(listRow(client)).toMatchObject({ unreadCount: 0, myLastReadSeq: 20 });
    unsubscribe();
  });
});

describe('applyReadReceipt — отставший ответ списка (#1127)', () => {
  it('летящий перезапрос читал сервер до коммита: отменяется, отставший ответ в кэш не ложится, запрос повторяется', async () => {
    const stale = { items: [row(CONV)], nextCursor: null };
    const fresh = { items: [row(CONV, { unreadCount: 0, myLastReadSeq: 20 })], nextCursor: null };
    let releaseStale: (value: Paginated<ConversationListItem>) => void = () => undefined;
    const queryFn = vi.fn<() => Promise<Paginated<ConversationListItem>>>(
      () =>
        new Promise<Paginated<ConversationListItem>>((resolve) => {
          releaseStale = resolve;
        }),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(chatKeys.conversations(), stale);
    const observer = new QueryObserver(client, { queryKey: chatKeys.conversations(), queryFn });
    const unsubscribe = observer.subscribe(() => undefined);
    expect(client.getQueryState(chatKeys.conversations())?.fetchStatus).toBe('fetching');

    queryFn.mockImplementation(() => Promise.resolve(fresh));
    await applyReadReceipt(client, CONV, receipt(0, 20));

    // Отменённый запрос переспрошен и принёс свежее; его поздний «отставший» ответ игнорируется.
    expect(queryFn).toHaveBeenCalledTimes(2);
    expect(listRow(client)).toMatchObject({ unreadCount: 0, myLastReadSeq: 20 });
    releaseStale(stale);
    await Promise.resolve();
    expect(listRow(client)).toMatchObject({ unreadCount: 0, myLastReadSeq: 20 });

    unsubscribe();
  });
});

describe('applyReadReceipt / applyOwnReadEvent — треды канала и unreadSummary (#1677)', () => {
  const CHANNEL = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const THREAD = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  it('квитанция треда канала не перезаписывает myLastReadSeq ленты и инвалидирует unreadSummary при нулевой дельте', async () => {
    const channelRow = row(CHANNEL, {
      type: 'project_channel',
      unreadCount: 0,
      unread: b(0),
      myLastReadSeq: 5,
      lastSeq: 5,
    });
    const client = clientWithList(channelRow);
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
    const channelRow = row(CHANNEL, {
      type: 'project_channel',
      unreadCount: 0,
      unread: b(0),
      myLastReadSeq: 5,
      lastSeq: 5,
    });
    const client = clientWithList(channelRow);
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
    const summaryData = summary(3);
    const summaryFn = vi.fn(() => new Promise(() => undefined));
    client.setQueryData(chatKeys.unreadSummary(), summaryData);
    client.setQueryData(chatKeys.conversations(), { items: [row(CONV)], nextCursor: null });
    const observer = new QueryObserver(client, {
      queryKey: chatKeys.unreadSummary(),
      queryFn: summaryFn,
    });
    const unsubscribe = observer.subscribe(() => undefined);

    await applyReadReceipt(client, CONV, receipt(0, 20));
    expect(summaryFn).toHaveBeenCalledTimes(1);
    unsubscribe();
  });
});
