import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import {
  totalUnreadBuckets,
  type ChatMessageReadPayload,
  type ChatUnreadSummary,
  type ConversationListItem,
  type Paginated,
  type ReadConversationResult,
  type UnreadBuckets,
} from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';
import { cachedConversation } from './chat-queries.js';
import { chatKeys } from './chat-keys.js';
import { invalidateConversationLists } from './conversation-list-invalidation.js';
import {
  affectedProjectSpaceIds,
  extractSingleRow,
  invalidateProjectSpaceDerived,
  invalidateProjectSpaceReadFallback,
  isProjectConversationsKey,
} from './conversation-rows.js';
import { hasCachedMessages, patchMessagesReadBy } from './ws-apply-read-by.js';

/** Окно подавления повторного фолбэк-рефетча от собственного WS-эха `chat.message_read` (изолировано на `QueryClient`). */
const RECENT_RECEIPT_MS = 3_000;
const recentReceiptsByClient = new WeakMap<
  QueryClient,
  Map<string, { upToSeq: number; at: number }>
>();

function recordRecentReceipt(
  queryClient: QueryClient,
  conversationId: string,
  upToSeq: number,
): void {
  let map = recentReceiptsByClient.get(queryClient);
  if (!map) {
    map = new Map();
    recentReceiptsByClient.set(queryClient, map);
  }
  const now = Date.now();
  map.set(conversationId, { upToSeq, at: now });
  if (map.size > 64) {
    for (const [id, entry] of map) {
      if (now - entry.at > RECENT_RECEIPT_MS) map.delete(id);
    }
  }
}

function isRecentReceiptEcho(
  queryClient: QueryClient,
  conversationId: string,
  upToSeq: number,
): boolean {
  const map = recentReceiptsByClient.get(queryClient);
  const entry = map?.get(conversationId);
  if (!entry) return false;
  if (Date.now() - entry.at > RECENT_RECEIPT_MS) {
    map?.delete(conversationId);
    return false;
  }
  return entry.upToSeq >= upToSeq;
}

/**
 * Подтверждение квитанции просмотров в кэше (#1127): число непрочитанного
 * пишет ТОЛЬКО сервер — клиент применяет остаток из ответа POST /read
 * (`unreadCount`: тот же предикат, что список бесед) и ничего не угадывает.
 *
 * Прежде клиент ставил слепой ноль на любую успешную квитанцию: «видел 4 из
 * 8» мигало нулём и возвращалось «4» после рефеча, а непрочитанные НИЖЕ
 * вьюпорта числились прочитанными до следующего опроса. Отказ квитанции
 * проглатывался — сообщение на экране, счётчик стоит.
 *
 * Три правила применения:
 * - отставшая квитанция (в кэше уже более поздняя отметка чтения) не применяется;
 * - копия строки, знающая сообщения новее квитанции (`lastSeq`), числом не
 *   правится — её число уже учитывает их;
 * - летящие перезапросы куста отменяются: они читали сервер ДО коммита
 *   квитанции и легли бы поверх числа отставшим значением. Отменённое
 *   переспрашивается — его могло нести чужое событие.
 */

type Cached =
  | Paginated<ConversationListItem>
  | InfiniteData<Paginated<ConversationListItem>>
  | ConversationListItem
  | { conversation: ConversationListItem; node: unknown };

/** Строки любой формы кэша куста: список, бесконечные вкладки, одиночная строка и обёртка `byProjectNode`. */
function itemsOf(data: Cached): ConversationListItem[] {
  if ('pages' in data) return data.pages.flatMap((page) => page.items);
  if ('items' in data) return data.items;
  const single = extractSingleRow(data);
  return single ? [single] : [];
}

function replaceItems(data: Cached, items: ConversationListItem[]): Cached {
  if ('pages' in data) {
    let offset = 0;
    return {
      ...data,
      pages: data.pages.map((page) => {
        const slice = items.slice(offset, offset + page.items.length);
        offset += page.items.length;
        return { ...page, items: slice };
      }),
    };
  }
  if ('items' in data) return { ...data, items };
  if ('conversation' in data) {
    return items[0] ? { ...data, conversation: items[0] } : data;
  }
  return (items[0] as Cached) ?? data;
}

/** Число квитанции применимо: копия не опередила её ни отметкой чтения, ни сообщениями.
 *  Для канала при квитанции треда (`threadRootId`) `myLastReadSeq` отражает ленту
 *  (`last_feed_read_seq`), поэтому не сравнивается с `seq` ответа в треде (#1677). */
function countsFor(
  row: ConversationListItem,
  receipt: ReadConversationResult,
  threadRootId?: string | null,
): boolean {
  const isChannelThread = row.type === 'project_channel' && Boolean(threadRootId);
  const seqOk = isChannelThread || (row.myLastReadSeq ?? 0) <= receipt.upToSeq;
  return seqOk && (row.lastMessage?.seq ?? 0) <= receipt.lastSeq;
}

function withReceipt(
  row: ConversationListItem,
  receipt: ReadConversationResult,
  threadRootId?: string | null,
): ConversationListItem {
  const isChannelThread = row.type === 'project_channel' && Boolean(threadRootId);
  return {
    ...row,
    ...(isChannelThread
      ? {}
      : { myLastReadSeq: Math.max(row.myLastReadSeq ?? 0, receipt.upToSeq) }),
    ...(countsFor(row, receipt, threadRootId)
      ? { unreadCount: receipt.unreadCount, unread: receipt.unread }
      : {}),
  };
}

/** Вычитает покомпонентную дельту бакетов непрочитанного, не опуская ниже нуля. */
function subtractBuckets(
  base: UnreadBuckets,
  before: UnreadBuckets,
  after: UnreadBuckets,
): UnreadBuckets {
  return {
    urgent: Math.max(0, base.urgent - (before.urgent - after.urgent)),
    important: Math.max(0, base.important - (before.important - after.important)),
    normal: Math.max(0, base.normal - (before.normal - after.normal)),
    quiet: Math.max(0, base.quiet - (before.quiet - after.quiet)),
  };
}

/** Сводка 2 непересекающихся вкладок (`chats` + `projects` = `total`) — точной разницей по бакетам (#456, #1510).
 *  Для квитанции треда канала (где список не патчится синхронно) и при нулевой дельте на ненулевой
 *  сводке дополнительно инвалидируется `unreadSummary`, чтобы счётчики на рейке/вкладке не залипали (#1677). */
function adjustSummary(
  queryClient: QueryClient,
  before: ConversationListItem,
  after: UnreadBuckets,
  movedForward = false,
  threadRootId?: string | null,
): void {
  const prev = before.unread;
  const changed =
    prev.urgent !== after.urgent ||
    prev.important !== after.important ||
    prev.normal !== after.normal ||
    prev.quiet !== after.quiet;
  const isProjectManaged =
    before.type === 'project_chat' ||
    before.type === 'project_node' ||
    (before.type === 'project_channel' && before.project != null);
  const inChats = before.type !== 'task' && before.type !== 'letter' && !isProjectManaged;
  const inProjects = !inChats;

  if (changed && !before.snoozed) {
    queryClient.setQueryData<ChatUnreadSummary>(chatKeys.unreadSummary(), (old) => {
      if (!old) return old;
      return {
        chats: inChats ? subtractBuckets(old.chats, prev, after) : old.chats,
        projects: inProjects ? subtractBuckets(old.projects, prev, after) : old.projects,
        total: subtractBuckets(old.total, prev, after),
      };
    });
  }

  const isChannelThread = before.type === 'project_channel' && Boolean(threadRootId);
  const summaryData = queryClient.getQueryData<ChatUnreadSummary>(chatKeys.unreadSummary());
  const bucketHasUnread =
    summaryData !== undefined &&
    totalUnreadBuckets(inChats ? summaryData.chats : summaryData.projects) > 0;
  // Кэш списка для ответов в треде канала обновляется отложенно (без патча в ws-apply),
  // поэтому локальная дельта может не совпадать со сводкой — перечитываем сводку с сервера.
  if (
    isChannelThread ||
    (!changed && !before.snoozed && (movedForward || Boolean(threadRootId)) && bucketHasUnread)
  ) {
    void queryClient.invalidateQueries({ queryKey: chatKeys.unreadSummary() });
  }

  if (inProjects && (changed || movedForward)) {
    void queryClient.invalidateQueries({ queryKey: chatKeys.projectsLists() });
    for (const spaceId of affectedProjectSpaceIds(queryClient, before.id, before)) {
      invalidateProjectSpaceDerived(queryClient, spaceId);
    }
  }
}

/** Предикат всех кэшей бесед: `chatKeys.conversations()` (кроме сводки `unread-summary`) + списки задач/писем пространств проектов. */
function isConversationRowCache(queryKey: readonly unknown[]): boolean {
  const bush = chatKeys.conversations();
  const isSummary =
    queryKey.length === 3 &&
    queryKey[0] === 'chat' &&
    queryKey[1] === 'conversations' &&
    queryKey[2] === 'unread-summary';
  if (isSummary) return false;
  const inBush = queryKey.length >= bush.length && bush.every((seg, i) => queryKey[i] === seg);
  return inBush || isProjectConversationsKey(queryKey);
}

/**
 * Провести подтверждение квитанции по всем копиям строки в кэше куста бесед
 * (список, вкладки, поиск, одиночные строки, задачи/письма в `ProjectSpace`) и по сводке.
 * Отменённые летящие перезапросы переспрашиваются в конце.
 */
export async function applyReadReceipt(
  queryClient: QueryClient,
  conversationId: string,
  receipt: ReadConversationResult,
  options?: { threadRootId?: string | null },
): Promise<void> {
  recordRecentReceipt(queryClient, conversationId, receipt.upToSeq);
  const me = useAuthStore.getState().user;
  const conversation = cachedConversation(queryClient, conversationId);
  // В групповых беседах сразу добавляем текущего пользователя в `readBy`
  // прочитанных чужих сообщений, не дожидаясь WS-эха `chat.message_read` (#1569).
  // Если беседы нет в кэше списка (например, обсуждение в «Ленте» проекта),
  // но её сообщения уже открыты — инвалидируем ленту для обновления `readBy`.
  if (me && receipt.upToSeq > 0) {
    if (conversation && conversation.type !== 'direct') {
      patchMessagesReadBy(
        queryClient,
        conversationId,
        {
          userId: me.id,
          upToSeq: receipt.upToSeq,
          readAt: receipt.readAt ?? new Date().toISOString(),
          threadRootId: options?.threadRootId ?? null,
        },
        me.id,
        { id: me.id, displayName: me.displayName, avatarUrl: me.avatarUrl ?? null },
        false,
      );
    } else if (!conversation && hasCachedMessages(queryClient, conversationId)) {
      void queryClient.invalidateQueries({ queryKey: chatKeys.messages(conversationId) });
    }
  }
  const filter = {
    predicate: (q: { queryKey: readonly unknown[] }) => isConversationRowCache(q.queryKey),
  };
  const flying = queryClient.getQueryCache().findAll({ ...filter, fetchStatus: 'fetching' });
  await Promise.all(
    flying.map((query) => queryClient.cancelQueries({ queryKey: query.queryKey, exact: true })),
  );

  const threadRootId = options?.threadRootId ?? null;
  const counted = queryClient
    .getQueriesData<Cached>(filter)
    .flatMap(([, data]) => (data ? itemsOf(data) : []))
    .find((row) => row.id === conversationId && countsFor(row, receipt, threadRootId));
  queryClient.setQueriesData<Cached>(filter, (data) => {
    if (!data) return data;
    const items = itemsOf(data);
    if (!items.some((row) => row.id === conversationId)) return data;
    return replaceItems(
      data,
      items.map((row) =>
        row.id === conversationId ? withReceipt(row, receipt, threadRootId) : row,
      ),
    );
  });
  if (counted) {
    const isChannelThread = counted.type === 'project_channel' && Boolean(threadRootId);
    adjustSummary(
      queryClient,
      counted,
      receipt.unread,
      !isChannelThread && receipt.upToSeq > (counted.myLastReadSeq ?? 0),
      threadRootId,
    );
  } else {
    // Беседа не нашлась в кэше (например, открыта из «Ленты» проекта): точечно перечитываем сводку, список проектов и производные «Ленты»/папок.
    void queryClient.invalidateQueries({ queryKey: chatKeys.unreadSummary() });
    void queryClient.invalidateQueries({ queryKey: chatKeys.projectsLists() });
    invalidateProjectSpaceReadFallback(queryClient, conversationId);
  }

  if (flying.length > 0) {
    await Promise.all(
      flying.map((query) => queryClient.refetchQueries({ queryKey: query.queryKey, exact: true })),
    );
  }
}

/**
 * Прочтение на ДРУГОМ устройстве (#771): своё `chat.message_read` двигает
 * `myLastReadSeq` во всех копиях строки, а точный остаток сервера
 * (`unreadCount` события) применяет только к копии, которая не знает
 * сообщений новее квитанции, — более новое непрочитанное не гасим.
 * Сводка правится разницей, как у собственного POST /read (#1127).
 */
export function applyOwnReadEvent(
  queryClient: QueryClient,
  payload: Pick<
    ChatMessageReadPayload,
    'conversationId' | 'upToSeq' | 'unreadCount' | 'unread' | 'lastSeq' | 'threadRootId'
  >,
): boolean {
  const { conversationId, upToSeq, unreadCount, unread, lastSeq, threadRootId = null } = payload;
  if (typeof upToSeq !== 'number') {
    invalidateConversationLists(queryClient);
    return true;
  }
  const knownSeq = lastSeq ?? upToSeq;
  const filter = {
    predicate: (q: { queryKey: readonly unknown[] }) => isConversationRowCache(q.queryKey),
  };
  const flying = queryClient.getQueryCache().findAll({ ...filter, fetchStatus: 'fetching' });
  if (flying.length > 0) {
    void Promise.all(
      flying.map((query) => queryClient.cancelQueries({ queryKey: query.queryKey, exact: true })),
    ).then(() =>
      Promise.all(
        flying.map((query) =>
          queryClient.refetchQueries({ queryKey: query.queryKey, exact: true }),
        ),
      ),
    );
  }
  const counted = queryClient
    .getQueriesData<Cached>(filter)
    .flatMap(([, data]) => (data ? itemsOf(data) : []))
    .find((row) => {
      if (row.id !== conversationId) return false;
      const isChannelThread = row.type === 'project_channel' && Boolean(threadRootId);
      const seqOk = isChannelThread || (row.myLastReadSeq ?? 0) <= upToSeq;
      return seqOk && (row.lastMessage?.seq ?? 0) <= knownSeq;
    });

  queryClient.setQueriesData<Cached>(filter, (data) => {
    if (!data) return data;
    const items = itemsOf(data);
    if (!items.some((row) => row.id === conversationId)) return data;
    return replaceItems(
      data,
      items.map((row) => {
        if (row.id !== conversationId) return row;
        const isChannelThread = row.type === 'project_channel' && Boolean(threadRootId);
        const seqOk = isChannelThread || (row.myLastReadSeq ?? 0) <= upToSeq;
        const fresh = unreadCount !== undefined && seqOk && (row.lastMessage?.seq ?? 0) <= knownSeq;
        return {
          ...row,
          ...(isChannelThread ? {} : { myLastReadSeq: Math.max(row.myLastReadSeq ?? 0, upToSeq) }),
          ...(fresh ? { unreadCount, ...(unread ? { unread } : {}) } : {}),
        };
      }),
    );
  });

  if (counted && unread !== undefined) {
    const isChannelThread = counted.type === 'project_channel' && Boolean(threadRootId);
    adjustSummary(
      queryClient,
      counted,
      unread,
      !isChannelThread && upToSeq > (counted.myLastReadSeq ?? 0),
      threadRootId,
    );
  } else if (!isRecentReceiptEcho(queryClient, conversationId, upToSeq)) {
    // Без сноса find-or-create ключей `by-project`/`by-task`/`by-letter` (#1051) и без дубля собственного эха.
    invalidateConversationLists(queryClient);
    invalidateProjectSpaceReadFallback(queryClient, conversationId);
  }
  return true;
}
