import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import type { ConversationListItem, Paginated } from '@nodus/contracts';

import { chatKeys } from './chat-keys.js';

/**
 * Одиночные строки беседы (#1051). Беседа задачи, письма, проекта, личка по
 * сотруднику и выборка deep-link лежат в кэше отдельными ключами под кустом
 * `chatKeys.conversations()` — это та же строка, что в списке, но читается
 * точечным запросом (беседа задачи/письма — find-or-create с транзакцией на
 * чтение). Событие ЛЮБОЙ беседы прежде перечитывало весь куст; теперь списки
 * обновляются по событию любой беседы, а строки — только по событию своей:
 * значок непрочитанного на вкладке чата карточки задачи остаётся живым, чужие
 * беседы его не трогают.
 */

const isRow = (data: unknown): data is ConversationListItem =>
  typeof data === 'object' &&
  data !== null &&
  'id' in data &&
  !('items' in data) &&
  !('pages' in data);

/** Обёртка ленивого чата папки проекта (`byProjectNode`, #456, #1516). */
const isNodeConversationEnvelope = (
  data: unknown,
): data is { conversation: ConversationListItem | null } =>
  typeof data === 'object' &&
  data !== null &&
  'conversation' in data &&
  !('id' in data) &&
  !('items' in data) &&
  !('pages' in data);

/** Ключи строк этой беседы в кэше (пусто — ни одна витрина её не держит). */
export function conversationRowKeys(
  queryClient: QueryClient,
  conversationId: string,
): (readonly unknown[])[] {
  const keys: (readonly unknown[])[] = [];
  for (const query of queryClient.getQueryCache().findAll({ queryKey: chatKeys.conversations() })) {
    const row = query.state.data;
    if (isRow(row) && row.id === conversationId) keys.push(query.queryKey);
  }
  return keys;
}

/** Строка беседы из кэшей списка: общий список, вкладки (бесконечные
 *  страницы), find-or-create (direct/by-task) и ленивые чаты папок (`byProjectNode`). */
export function cachedConversation(
  queryClient: QueryClient,
  conversationId: string,
): ConversationListItem | undefined {
  type Cached =
    | Paginated<ConversationListItem>
    | InfiniteData<Paginated<ConversationListItem>>
    | ConversationListItem
    | { conversation: ConversationListItem | null }
    | undefined;
  for (const [, data] of queryClient.getQueriesData<Cached>({
    queryKey: chatKeys.conversations(),
  })) {
    if (!data) continue;
    if (isNodeConversationEnvelope(data)) {
      if (data.conversation && data.conversation.id === conversationId) return data.conversation;
      continue;
    }
    const items =
      'pages' in data ? data.pages.flatMap((p) => p.items) : 'items' in data ? data.items : [data];
    const hit = items.find((c) => c.id === conversationId);
    if (hit) return hit;
  }
  return undefined;
}
