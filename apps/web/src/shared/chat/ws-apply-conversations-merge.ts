import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import type { ConversationListItem, Paginated } from '@nodus/contracts';

import { api } from '../api-client.js';
import { chatKeys } from './chat-keys.js';
import { cachedConversation, extractSingleRow } from './conversation-rows.js';
import {
  isMessageDeleted,
  isThreadRecentlyUnwatched,
  keepRolledBackLastMessage,
} from './deleted-messages-state.js';

/**
 * Защита строк списка бесед от отката устаревшим HTTP-ответом (#1403, #1525, #1880, #1955).
 * Вынесено из `ws-apply-conversations.ts` для соблюдения I5 (≤ 300 строк).
 */

/** Защита одной строки беседы от перезатирания более свежего `lastMessage` / `readAt`. */
export function mergeStaleConversationRow(
  cached: ConversationListItem | undefined,
  row: ConversationListItem,
): ConversationListItem {
  const rolledBack = keepRolledBackLastMessage(cached, row);
  if (rolledBack) return rolledBack;
  if (!cached?.lastMessage || isMessageDeleted(cached.lastMessage.id)) return row;
  const cachedLast = cached.lastMessage;
  // После снятия «Следить» в треде канала доверяем серверному откату превью и времени (#1955).
  if (cachedLast.threadRootId && isThreadRecentlyUnwatched(row.id, cachedLast.threadRootId)) {
    return row;
  }
  const incomingLast = row.lastMessage;
  if (!incomingLast || cachedLast.seq > incomingLast.seq) {
    const lastActivityAt =
      cached.lastActivityAt !== null &&
      (row.lastActivityAt === null || cached.lastActivityAt > row.lastActivityAt)
        ? cached.lastActivityAt
        : row.lastActivityAt;
    return { ...row, lastMessage: cachedLast, lastActivityAt };
  }
  if (
    cachedLast.seq === incomingLast.seq &&
    cachedLast.readAt !== null &&
    incomingLast.readAt === null &&
    incomingLast.deletedAt === null &&
    (cachedLast.editNotifiedAt ?? null) === (incomingLast.editNotifiedAt ?? null) &&
    // Если число участников уменьшилось (исключили единственного прочитавшего),
    // доверяем серверному null и не замораживаем устаревшую двойную галку (#1516).
    row.membersCount >= cached.membersCount
  ) {
    return { ...row, lastMessage: { ...incomingLast, readAt: cachedLast.readAt } };
  }
  return row;
}

/** Защита страницы списка бесед от отката более свежего `lastMessage` / `readAt`. */
export function mergeStaleConversationPage(
  queryClient: QueryClient,
  queryKey: readonly unknown[],
  incoming: Paginated<ConversationListItem>,
): Paginated<ConversationListItem> {
  const cachedById = collectCachedConversations(queryClient, queryKey);
  if (cachedById.size === 0) return incoming;
  const items = incoming.items.map((row) => mergeStaleConversationRow(cachedById.get(row.id), row));
  return items.some((item, i) => item !== incoming.items[i]) ? { ...incoming, items } : incoming;
}

/** Защита одиночного запроса беседы (`by-task`, `by-letter`, `by-project`, `:id`, `direct`). */
export function mergeStaleConversationItem(
  queryClient: QueryClient,
  queryKey: readonly unknown[],
  incoming: ConversationListItem,
): ConversationListItem {
  const direct = extractSingleRow(queryClient.getQueryData(queryKey));
  const cached = direct ?? cachedConversation(queryClient, incoming.id);
  return mergeStaleConversationRow(cached, incoming);
}

/** Сбор уже закэшированных строк бесед для сравнения свежести при рефетче. */
function collectCachedConversations(
  queryClient: QueryClient,
  queryKey: readonly unknown[],
): Map<string, ConversationListItem> {
  const byId = new Map<string, ConversationListItem>();
  const addItems = (items: readonly ConversationListItem[] | undefined) => {
    for (const item of items ?? []) byId.set(item.id, item);
  };
  const direct = queryClient.getQueryData<
    Paginated<ConversationListItem> | InfiniteData<Paginated<ConversationListItem>>
  >(queryKey);
  if (direct && 'pages' in direct) {
    for (const page of direct.pages) addItems(page.items);
  } else if (direct && 'items' in direct) {
    addItems(direct.items);
  }
  const base = queryClient.getQueryData<Paginated<ConversationListItem>>(chatKeys.conversations());
  addItems(base?.items);
  return byId;
}

/** Загрузка страницы списка бесед с защитой от гонки рефетча (#1403). */
export async function fetchSafeConversationPage(
  queryClient: QueryClient,
  queryKey: readonly unknown[],
  url: string,
): Promise<Paginated<ConversationListItem>> {
  const page = await api<Paginated<ConversationListItem>>(url);
  return mergeStaleConversationPage(queryClient, queryKey, page);
}
