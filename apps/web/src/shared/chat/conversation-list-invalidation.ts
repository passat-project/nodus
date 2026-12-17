import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import {
  NO_PROJECT_SPACE_ID,
  type ChatMessage,
  type ConversationListItem,
  type Paginated,
} from '@nodus/contracts';

import { invalidateNow } from '../api/task-invalidate.js';
import { useAuthStore } from '../auth-store.js';
import { chatKeys } from './chat-keys.js';
import { isNotesConversation } from './conversations.js';
import {
  affectedProjectSpaceIds,
  cachedConversation,
  conversationRowKeys,
} from './conversation-rows.js';

/**
 * Списки бесед — точечно (#1051). Префикс `chatKeys.conversations()` накрывает
 * не только список и вкладки мессенджера, но и «тяжёлых соседей»: беседы
 * задач, писем и проектов (`by-task`/`by-letter`/`by-project` — на сервере это
 * find-or-create с транзакцией на КАЖДОЕ чтение), личные беседы по сотруднику
 * и выборку deep-link. Прежде любое событие любого чата рефечило весь куст:
 * на проде `GET /chat/conversations` вызывался 4350 раз за 14 часов, а при
 * открытой карточке задачи каждое чужое сообщение повторяло её синхронизацию
 * участников.
 *
 * Обновляют списки: сам список (превью, порядок по активности), вкладки
 * мессенджера, пикеры поиска и сводка непрочитанных по вкладкам. Одиночные
 * строки куста обновляет событие своей беседы — `conversation-rows.ts`.
 */
export function invalidateConversationLists(queryClient: QueryClient): void {
  const base = chatKeys.conversations();
  void invalidateNow(queryClient, base, { exact: true });
  void invalidateNow(queryClient, [...base, 'scope']);
  void invalidateNow(queryClient, [...base, 'search']);
  void invalidateNow(queryClient, chatKeys.unreadSummary());
  void invalidateNow(queryClient, chatKeys.projectsLists());
}

/** Инвалидирует вкладки и сводки одного пространства проекта или «Без проекта» (#1585). */
export function invalidateProjectSpaceAll(queryClient: QueryClient, spaceId: string): void {
  void invalidateNow(queryClient, chatKeys.projectSpaceSummary(spaceId));
  void invalidateNow(queryClient, chatKeys.projectConversationsPrefix(spaceId));
  void invalidateNow(queryClient, chatKeys.projectFeed(spaceId));
  if (spaceId !== NO_PROJECT_SPACE_ID) {
    void invalidateNow(queryClient, chatKeys.projectNodesSummary(spaceId));
  }
}

/** Единая инвалидация после локальной мутации беседы (сообщения, опросы, управление, #1585). */
export function invalidateChatConversationMutation(
  queryClient: QueryClient,
  conversationId: string,
): void {
  invalidateConversationLists(queryClient);
  void invalidateNow(queryClient, chatKeys.conversation(conversationId));
  for (const key of conversationRowKeys(queryClient, conversationId)) {
    void invalidateNow(queryClient, key);
  }
  const cached = cachedConversation(queryClient, conversationId);
  for (const spaceId of affectedProjectSpaceIds(queryClient, conversationId, cached)) {
    invalidateProjectSpaceAll(queryClient, spaceId);
  }
}

/** Ключ куста бесед (им инвалидируют батчеры и мутации) — провести точечно. */
export function isConversationListsKey(key: readonly unknown[]): boolean {
  return JSON.stringify(key) === JSON.stringify(chatKeys.conversations());
}

/**
 * Прогревает кэш нового или только что открытого личного диалога ДО навигации (#1589):
 * исключает многократную перерисовку правой панели («Выберите беседу» → пусто → скелетон → пустой чат).
 */
export function warmDirectConversationCache(
  queryClient: QueryClient,
  conversation: ConversationListItem,
): void {
  const ready: ConversationListItem = conversation.hidden
    ? { ...conversation, hidden: false }
    : conversation;

  queryClient.setQueryData(chatKeys.conversation(ready.id), ready);
  queryClient.setQueryData(chatKeys.conversationLookup(ready.id), ready);

  // #1595: пустой личный чат (без сообщений и черновика) не попадает в список
  // до первой отправки/сохранения черновика — иначе простое открытие профиля
  // добавляло бы в список беседу, которой на сервере там нет. Исключения
  // совпадают с серверным предикатом: «Избранное» (с собой), системные
  // беседы компании и не-direct типы.
  const meId = useAuthStore.getState().user?.id ?? null;
  const isListException =
    ready.type !== 'direct' ||
    isNotesConversation(ready, meId) ||
    ready.systemKey === 'company_general' ||
    ready.systemKey === 'company_news';
  const lm = ready.lastMessage;
  const listVisible =
    isListException ||
    ready.draft !== null ||
    (lm !== null && lm.kind !== 'system' && lm.deletedAt === null);
  if (listVisible) {
    queryClient.setQueryData<Paginated<ConversationListItem>>(chatKeys.conversations(), (old) => {
      if (!old) return old;
      if (old.items.some((c) => c.id === ready.id)) return old;
      return { ...old, items: [ready, ...old.items] };
    });

    queryClient.setQueryData<InfiniteData<Paginated<ConversationListItem>>>(
      chatKeys.scoped('chats', undefined, false, false),
      (old) => {
        if (!old || old.pages.length === 0) return old;
        if (old.pages.some((p) => p.items.some((c) => c.id === ready.id))) return old;
        const [first, ...rest] = old.pages;
        return { ...old, pages: [{ ...first!, items: [ready, ...first!.items] }, ...rest] };
      },
    );
  }

  if (
    ready.lastMessage === null &&
    queryClient.getQueryData(chatKeys.messages(ready.id)) === undefined
  ) {
    queryClient.setQueryData<Paginated<ChatMessage>>(chatKeys.messages(ready.id), {
      items: [],
      nextCursor: null,
    });
  }
}
