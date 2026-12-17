import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import { NO_PROJECT_SPACE_ID, type ConversationListItem, type Paginated } from '@nodus/contracts';

import { chatKeys } from './chat-keys.js';

/**
 * Одиночные строки беседы (#1051). Беседа задачи, письма, проекта, папки
 * (`byProjectNode` — обёртка `{ conversation, node }`), личка по сотруднику и
 * выборка deep-link лежат в кэше отдельными ключами под кустом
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

/** Извлекает `ConversationListItem` из одиночной строки или обёртки `{ conversation, node }` (`byProjectNode`, #456, #1516). */
export function extractSingleRow(data: unknown): ConversationListItem | undefined {
  if (isRow(data)) return data;
  if (typeof data === 'object' && data !== null && 'conversation' in data) {
    const inner = (data as { conversation?: unknown }).conversation;
    if (isRow(inner)) return inner;
  }
  return undefined;
}

/** Ключи строк этой беседы в кэше (включая `byProjectNode`; пусто — ни одна витрина её не держит). */
export function conversationRowKeys(
  queryClient: QueryClient,
  conversationId: string,
): (readonly unknown[])[] {
  const keys: (readonly unknown[])[] = [];
  for (const query of queryClient.getQueryCache().findAll({ queryKey: chatKeys.conversations() })) {
    const row = extractSingleRow(query.state.data);
    if (row && row.id === conversationId) keys.push(query.queryKey);
  }
  return keys;
}

/** Проверяет, является ли ключ запросом списка задач/писем пространства проекта (`['chat', 'projects', projectId, 'conversations', ...]`). */
export function isProjectConversationsKey(queryKey: readonly unknown[]): boolean {
  return queryKey[0] === 'chat' && queryKey[1] === 'projects' && queryKey[3] === 'conversations';
}

/** Строка беседы из кэшей списка: общий список, вкладки (бесконечные
 *  страницы), find-or-create (direct/by-task/byProjectNode) и списки задач/писем внутри проектов. */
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
  const sources = [
    ...queryClient.getQueriesData<Cached>({ queryKey: chatKeys.conversations() }),
    ...queryClient.getQueriesData<Cached>({
      predicate: (q) => isProjectConversationsKey(q.queryKey),
    }),
  ];
  for (const [, data] of sources) {
    if (!data) continue;
    if ('pages' in data) {
      const hit = data.pages.flatMap((p) => p.items).find((c) => c.id === conversationId);
      if (hit) return hit;
      continue;
    }
    if ('items' in data) {
      const hit = data.items.find((c) => c.id === conversationId);
      if (hit) return hit;
      continue;
    }
    const single = extractSingleRow(data);
    if (single && single.id === conversationId) return single;
  }
  return undefined;
}

/**
 * Есть ли беседа в кэшах СПИСКОВ (основной список, вкладки `scoped` и списки
 * задач/писем проектов), а не только в одиночных find-or-create ключах.
 * #1595: пустой `direct` прогревает одиночный кэш без строки в списках —
 * WS-событие `message_sent` обязано перечитать список, если строки в нём нет.
 */
export function inListCaches(queryClient: QueryClient, conversationId: string): boolean {
  const lists = queryClient.getQueriesData<
    Paginated<ConversationListItem> | InfiniteData<Paginated<ConversationListItem>>
  >({
    predicate: (q) =>
      // #1595: фильтрованные scoped-кэши (поиск/фильтры) не считаем списком:
      // серверный поиск обходит фильтр видимости, пустой direct в нём есть.
      (q.queryKey[0] === 'chat' &&
        q.queryKey[1] === 'conversations' &&
        (q.queryKey.length === 2 || (q.queryKey[2] === 'scope' && q.queryKey.length === 4))) ||
      isProjectConversationsKey(q.queryKey),
  });
  for (const [, data] of lists) {
    if (!data) continue;
    if ('pages' in data) {
      if (data.pages.some((page) => page.items.some((c) => c.id === conversationId))) return true;
      continue;
    }
    if (data.items.some((c) => c.id === conversationId)) return true;
  }
  return false;
}

/** Ищет `spaceId` проектов (и `no-project`), в чьих закэшированных «Лентах» или сводках папок есть `conversationId`. */
export function findProjectSpaceIdsByConversation(
  queryClient: QueryClient,
  conversationId: string,
): string[] {
  const ids = new Set<string>();
  const feeds = queryClient.getQueriesData<
    InfiniteData<{ items?: Array<{ conversationId?: string }> }>
  >({
    predicate: (q) =>
      q.queryKey[0] === 'chat' &&
      q.queryKey[1] === 'projects' &&
      typeof q.queryKey[2] === 'string' &&
      q.queryKey[3] === 'feed',
  });
  for (const [key, data] of feeds) {
    const pages = data?.pages;
    if (!Array.isArray(pages)) continue;
    if (pages.some((page) => page.items?.some((card) => card.conversationId === conversationId))) {
      ids.add(key[2] as string);
    }
  }
  const nodesSummaries = queryClient.getQueriesData<{
    items?: Array<{ conversationId?: string | null }>;
  }>({
    predicate: (q) =>
      q.queryKey[0] === 'chat' &&
      q.queryKey[1] === 'projects' &&
      typeof q.queryKey[2] === 'string' &&
      q.queryKey[3] === 'nodes-summary',
  });
  for (const [key, data] of nodesSummaries) {
    if (data?.items?.some((item) => item.conversationId === conversationId)) {
      ids.add(key[2] as string);
    }
  }
  const spaceConvs = queryClient.getQueriesData<InfiniteData<{ items?: Array<{ id?: string }> }>>({
    predicate: (q) => isProjectConversationsKey(q.queryKey) && typeof q.queryKey[2] === 'string',
  });
  for (const [key, data] of spaceConvs) {
    if (data?.pages?.some((page) => page.items?.some((item) => item.id === conversationId))) {
      ids.add(key[2] as string);
    }
  }
  return [...ids];
}

/** Проверяет, есть ли в кэше хотя бы один запрос выбранного пространства проекта (`projectId` или `no-project`). */
function hasCachedProjectSpace(queryClient: QueryClient, spaceId: string): boolean {
  return (
    queryClient.getQueryCache().findAll({
      predicate: (q) =>
        q.queryKey[0] === 'chat' && q.queryKey[1] === 'projects' && q.queryKey[2] === spaceId,
    }).length > 0
  );
}

/**
 * Возвращает все `spaceId` (реальных проектов и `no-project`), затронутые беседой:
 * объединяет кэши `feed`/`nodes-summary`/`projectConversations`, `row.project.id`
 * и виртуальное пространство `no-project` для задач/писем (включая стороннего наблюдателя
 * открытого проекта и ещё не закэшированную беседу).
 */
export function affectedProjectSpaceIds(
  queryClient: QueryClient,
  conversationId: string,
  row?: ConversationListItem | null,
  allowUnknownNoProject = true,
): string[] {
  const ids = new Set(findProjectSpaceIdsByConversation(queryClient, conversationId));
  if (row?.project?.id) ids.add(row.project.id);
  const maybeNoProject = row ? row.type === 'task' || row.type === 'letter' : allowUnknownNoProject;
  if (
    maybeNoProject &&
    ((row && !row.project?.id) || hasCachedProjectSpace(queryClient, NO_PROJECT_SPACE_ID))
  ) {
    ids.add(NO_PROJECT_SPACE_ID);
  }
  return [...ids];
}

/** Возвращает активные (`type: 'active'`) `spaceId` открытого сейчас в UI пространства проекта (обычно ≤ 1). */
export function activeProjectSpaceIds(queryClient: QueryClient): string[] {
  const ids = new Set<string>();
  const active = queryClient.getQueryCache().findAll({
    type: 'active',
    predicate: (q) =>
      q.queryKey[0] === 'chat' &&
      q.queryKey[1] === 'projects' &&
      typeof q.queryKey[2] === 'string' &&
      (q.queryKey[3] === 'space-summary' ||
        q.queryKey[3] === 'feed' ||
        q.queryKey[3] === 'conversations'),
  });
  for (const query of active) ids.add(query.queryKey[2] as string);
  return [...ids];
}

/** Точечно инвалидирует производные кэши одного пространства проекта (сводка вкладок, «Лента», дерево папок). */
export function invalidateProjectSpaceDerived(queryClient: QueryClient, spaceId: string): void {
  void queryClient.invalidateQueries({ queryKey: chatKeys.projectSpaceSummary(spaceId) });
  void queryClient.invalidateQueries({ queryKey: chatKeys.projectFeed(spaceId) });
  if (spaceId !== NO_PROJECT_SPACE_ID) {
    void queryClient.invalidateQueries({ queryKey: chatKeys.projectNodesSummary(spaceId) });
  }
}

/** Точечный фолбэк при прочтении беседы, отсутствующей в кэше списков (например, карточка из «Ленты»). */
export function invalidateProjectSpaceReadFallback(
  queryClient: QueryClient,
  conversationId: string,
): void {
  const spaceIds = findProjectSpaceIdsByConversation(queryClient, conversationId);
  if (spaceIds.length > 0) {
    for (const spaceId of spaceIds) invalidateProjectSpaceDerived(queryClient, spaceId);
    return;
  }
  // Если пространство не найдено в кэше, точечно обновляем только активные производные запросы без сброса `conversations`.
  void queryClient.invalidateQueries({
    predicate: (q) =>
      q.queryKey[0] === 'chat' &&
      q.queryKey[1] === 'projects' &&
      typeof q.queryKey[2] === 'string' &&
      (q.queryKey[3] === 'feed' ||
        q.queryKey[3] === 'nodes-summary' ||
        q.queryKey[3] === 'space-summary'),
    refetchType: 'active',
  });
}

/** Все `spaceId` (проекты и `no-project`), уже открывавшиеся в этой сессии и лежащие в кэше (#1585). */
export function cachedProjectSpaceIds(queryClient: QueryClient): string[] {
  const ids = new Set<string>();
  const queries = queryClient.getQueryCache().findAll({
    predicate: (q) =>
      q.queryKey[0] === 'chat' &&
      q.queryKey[1] === 'projects' &&
      typeof q.queryKey[2] === 'string' &&
      q.queryKey[2] !== 'list',
  });
  for (const query of queries) ids.add(query.queryKey[2] as string);
  return [...ids];
}

/** Ключи открытых/закэшированных папок (`byProjectNode`), у которых ещё нет беседы (`conversation === null`, #1585). */
export function emptyProjectNodeKeys(
  queryClient: QueryClient,
  projectId?: string | null,
): (readonly unknown[])[] {
  const keys: (readonly unknown[])[] = [];
  const prefix = projectId
    ? [...chatKeys.conversations(), 'project-node', projectId]
    : [...chatKeys.conversations(), 'project-node'];
  for (const query of queryClient.getQueryCache().findAll({ queryKey: prefix })) {
    const data = query.state.data as { conversation?: ConversationListItem | null } | undefined;
    if (data && data.conversation === null) {
      keys.push(query.queryKey);
    }
  }
  return keys;
}

/** Собирает `spaceId` пространств проектов для инвалидации по событию беседы (#1585). */
export function targetProjectSpaces(
  queryClient: QueryClient,
  opts: {
    conversationId?: string | null;
    fallbackActive?: boolean;
    includeCachedSpaces?: boolean;
    allowUnknownNoProject?: boolean;
  },
): string[] {
  if (opts.includeCachedSpaces) {
    return cachedProjectSpaceIds(queryClient);
  }
  const ids = new Set<string>();
  if (opts.conversationId) {
    const cached = cachedConversation(queryClient, opts.conversationId);
    for (const id of affectedProjectSpaceIds(
      queryClient,
      opts.conversationId,
      cached,
      opts.allowUnknownNoProject ?? true,
    )) {
      ids.add(id);
    }
    if (!cached && opts.fallbackActive) {
      for (const id of activeProjectSpaceIds(queryClient)) ids.add(id);
    }
  } else if (opts.fallbackActive) {
    for (const id of activeProjectSpaceIds(queryClient)) ids.add(id);
  }
  return [...ids];
}
