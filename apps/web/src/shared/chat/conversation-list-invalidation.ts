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
  isProjectConversationsKey,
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

/** Единая инвалидация после локальной мутации беседы (сообщения, опросы, управление, #1585, #1955). */
export function invalidateChatConversationMutation(
  queryClient: QueryClient,
  conversationId: string,
): void {
  invalidateConversationLists(queryClient);
  void invalidateNow(queryClient, chatKeys.conversation(conversationId));
  void invalidateNow(queryClient, chatKeys.channelThreads(conversationId));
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

/** Ключи данных одной беседы (лента с тредами, закрепы, состояния тредов,
 *  участники, строка `conversation(id)` и одиночные строки беседы) без дублей. */
export function conversationMembershipKeys(
  queryClient: QueryClient,
  conversationId: string,
): (readonly unknown[])[] {
  const keys = [
    chatKeys.messages(conversationId),
    chatKeys.pins(conversationId),
    chatKeys.threadStates(conversationId),
    chatKeys.channelThreads(conversationId),
    chatKeys.members(conversationId),
    chatKeys.conversation(conversationId),
    ...conversationRowKeys(queryClient, conversationId),
  ];
  const seen = new Set<string>();
  return keys.filter((key) => {
    const stamp = JSON.stringify(key);
    if (seen.has(stamp)) return false;
    seen.add(stamp);
    return true;
  });
}

function withoutConversation(
  items: ConversationListItem[],
  conversationId: string,
): ConversationListItem[] {
  return items.some((item) => item.id === conversationId)
    ? items.filter((item) => item.id !== conversationId)
    : items;
}

/** Синхронно убирает строку исключённой беседы из кэшей списков, не трогая соседей. */
function dropConversationFromListCaches(queryClient: QueryClient, conversationId: string): void {
  queryClient.setQueryData<Paginated<ConversationListItem>>(chatKeys.conversations(), (old) => {
    if (!old) return old;
    const items = withoutConversation(old.items, conversationId);
    return items === old.items ? old : { ...old, items };
  });
  const stripInfinite = (old: InfiniteData<Paginated<ConversationListItem>> | undefined) => {
    if (!old) return old;
    let changed = false;
    const pages = old.pages.map((page) => {
      const items = withoutConversation(page.items, conversationId);
      if (items === page.items) return page;
      changed = true;
      return { ...page, items };
    });
    return changed ? { ...old, pages } : old;
  };
  queryClient.setQueriesData<InfiniteData<Paginated<ConversationListItem>>>(
    { queryKey: [...chatKeys.conversations(), 'scope'] },
    stripInfinite,
  );
  queryClient.setQueriesData<InfiniteData<Paginated<ConversationListItem>>>(
    { predicate: (q) => isProjectConversationsKey(q.queryKey) },
    stripInfinite,
  );
  queryClient.setQueriesData<Paginated<ConversationListItem>>(
    { queryKey: [...chatKeys.conversations(), 'search'] },
    (old) => {
      if (!old) return old;
      const items = withoutConversation(old.items, conversationId);
      return items === old.items ? old : { ...old, items };
    },
  );
}

/**
 * Меня исключили из беседы (#1633): синхронно сбрасываем ТОЛЬКО данные этой
 * беседы и убираем её строку из списков, не обнуляя кэш остальных чатов.
 * Сброс по префиксу куста `conversations()` обнулил бы все беседы сразу:
 * открытый чат размонтировался бы (окно стикеров с черновиками закрылось бы),
 * а список на миг показал бы «Выберите беседу». Инвалидацию списков, сводок и
 * затронутых пространств проекта делает вызывающий через батчер (джиттер и
 * коалесинг с событиями других участников). Возвращает затронутые пространства.
 */
export function forgetRemovedConversation(
  queryClient: QueryClient,
  conversationId: string,
): string[] {
  const cached = cachedConversation(queryClient, conversationId);
  const spaceIds = affectedProjectSpaceIds(queryClient, conversationId, cached);
  // Для одиночных строк find-or-create (`byTask`, `byLetter`, `byProject*`)
  // используем `cancelQueries` + `removeQueries`; для `direct` ставим явный
  // терминальный `null`, чтобы повторный рендер `EmployeeCard` не пересоздавал
  // только что удалённый личный чат (#1688). Для `lookup` ставим `null`, чтобы
  // `useActiveConversation` не запускал повторный 5-страничный скан.
  const membershipKeys = conversationMembershipKeys(queryClient, conversationId);
  const singleRowKeys = conversationRowKeys(queryClient, conversationId);
  const singleRowStamps = new Set(singleRowKeys.map((k) => JSON.stringify(k)));
  const resetOnlyKeys = [
    ...membershipKeys.filter((k) => !singleRowStamps.has(JSON.stringify(k))),
    [...chatKeys.all, 'lookup', conversationId],
    [...chatKeys.all, 'poll-voters', conversationId],
    [...chatKeys.all, 'vault', 'counts', conversationId],
    [...chatKeys.all, 'vault', 'list', conversationId],
  ];
  for (const key of singleRowKeys) {
    void queryClient.cancelQueries({ queryKey: key });
    // Для `direct` ставим терминальный `null` (#1688), чтобы повторный рендер
    // `EmployeeCard` не вызывал `POST /direct/:userId` и не пересоздавал чат.
    if (key[2] === 'direct') {
      queryClient.setQueryData(key, null);
    } else {
      queryClient.removeQueries({ queryKey: key });
    }
  }
  for (const key of resetOnlyKeys) void queryClient.resetQueries({ queryKey: key });
  const lookupKey = chatKeys.conversationLookup(conversationId);
  void queryClient.cancelQueries({ queryKey: lookupKey });
  queryClient.setQueryData(lookupKey, null);
  dropConversationFromListCaches(queryClient, conversationId);
  return spaceIds;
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

  const meId = useAuthStore.getState().user?.id ?? null;
  if (meId !== null && ready.type === 'direct' && !isNotesConversation(ready, meId)) {
    const peer = ready.membersPreview.find((m) => m.id !== meId);
    if (peer) {
      queryClient.setQueryData(chatKeys.direct(peer.id), ready);
    }
  }

  // #1595: пустой личный чат (без сообщений и черновика) не попадает в список
  // до первой отправки/сохранения черновика — иначе простое открытие профиля
  // добавляло бы в список беседу, которой на сервере там нет. Исключения
  // совпадают с серверным предикатом: «Избранное» (с собой), системные
  // беседы компании и не-direct типы.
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
