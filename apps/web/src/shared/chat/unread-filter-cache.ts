import type { InfiniteData, Query, QueryClient } from '@tanstack/react-query';
import {
  NO_PROJECT_SPACE_ID,
  totalUnreadBuckets,
  type ConversationListItem,
  type Paginated,
} from '@nodus/contracts';

import type { ConversationScope } from './chat-keys.js';
import { findProjectSpaceIdsByConversation } from './conversation-rows.js';

/** Опции ключа отфильтрованного списка (последний элемент ключа — объект). */
type FilterOptions = { search?: string; includeClosed?: boolean; unreadOnly?: boolean };

type ParsedUnreadOnlyKey =
  | { family: 'scoped'; scope: ConversationScope; options: FilterOptions }
  | { family: 'projects'; options: FilterOptions }
  | {
      family: 'project-conversations';
      projectId: string;
      kind: 'task' | 'letter';
      options: FilterOptions;
    };

type ConversationPages = InfiniteData<Paginated<ConversationListItem>>;

/** Окно коалесинга точечных переспросов «Новые» (без синхронного удара в API из WS-пути). */
const INVALIDATE_DELAY_MS = 400;
const INVALIDATE_JITTER_MS = 400;

const invalidateTimers = new WeakMap<QueryClient, Map<string, ReturnType<typeof setTimeout>>>();
const flightWatchers = new WeakMap<QueryClient, Set<string>>();

interface FetchTracker {
  completed: WeakMap<Query, number>;
  statuses: WeakMap<Query, string>;
}

const fetchTrackers = new WeakMap<QueryClient, FetchTracker>();

/** Считает завершения реальных fetch (в отличие от локального setQueryData). */
function getFetchTracker(queryClient: QueryClient): FetchTracker {
  let tracker = fetchTrackers.get(queryClient);
  if (tracker) return tracker;
  const completed = new WeakMap<Query, number>();
  const statuses = new WeakMap<Query, string>();
  queryClient.getQueryCache().subscribe((event) => {
    const query = event.query;
    const prev = statuses.get(query);
    const next = query.state.fetchStatus;
    statuses.set(query, next);
    if (prev === 'fetching' && next === 'idle') {
      completed.set(query, (completed.get(query) ?? 0) + 1);
    }
  });
  tracker = { completed, statuses };
  fetchTrackers.set(queryClient, tracker);
  return tracker;
}

function isFilterOptions(value: unknown): value is FilterOptions {
  return typeof value === 'object' && value !== null;
}

function parseUnreadOnlyKey(key: readonly unknown[]): ParsedUnreadOnlyKey | null {
  if (key[0] !== 'chat') return null;
  if (key[1] === 'conversations' && key[2] === 'scope' && typeof key[3] === 'string') {
    if (!isFilterOptions(key[4]) || key[4].unreadOnly !== true) return null;
    return { family: 'scoped', scope: key[3] as ConversationScope, options: key[4] };
  }
  if (key[1] === 'projects' && key[2] === 'list') {
    if (!isFilterOptions(key[3]) || key[3].unreadOnly !== true) return null;
    return { family: 'projects', options: key[3] };
  }
  if (
    key[1] === 'projects' &&
    typeof key[2] === 'string' &&
    key[3] === 'conversations' &&
    (key[4] === 'task' || key[4] === 'letter')
  ) {
    if (!isFilterOptions(key[5]) || key[5].unreadOnly !== true) return null;
    return {
      family: 'project-conversations',
      projectId: key[2],
      kind: key[4],
      options: key[5],
    };
  }
  return null;
}

function hasSearch(options: FilterOptions): boolean {
  return typeof options.search === 'string' && options.search.trim().length > 0;
}

/** Совпадает ли беседа с областью scoped-вкладки (зеркало серверного scope-фильтра). */
function matchesScope(scope: ConversationScope, conversation: ConversationListItem): boolean {
  switch (scope) {
    case 'all':
      return true;
    case 'tasks':
      return conversation.type === 'task';
    case 'letters':
      return conversation.type === 'letter';
    case 'chats':
      return (
        conversation.type === 'direct' ||
        conversation.type === 'group' ||
        (conversation.type === 'project_channel' && conversation.project == null)
      );
    default:
      return false;
  }
}

/** Беседа меняет список проектов (есть проектная сущность/канал проекта). */
function affectsProjectsList(conversation: ConversationListItem): boolean {
  if (conversation.type === 'task' || conversation.type === 'letter') return true;
  if (conversation.project == null) return false;
  return (
    conversation.type === 'project_channel' ||
    conversation.type === 'project_chat' ||
    conversation.type === 'project_node'
  );
}

/** Наблюдательская задача/письмо открытого проекта лежит в «Без проекта» с заполненным project.id. */
function inNoProjectSpace(queryClient: QueryClient, conversation: ConversationListItem): boolean {
  if (conversation.project == null) return true;
  return findProjectSpaceIdsByConversation(queryClient, conversation.id).includes(
    NO_PROJECT_SPACE_ID,
  );
}

/** Закрытая задача/письмо с одними тихими непрочитанными скрыта серверным фильтром. */
function hiddenByClosedEntity(conversation: ConversationListItem, options: FilterOptions): boolean {
  if (options.includeClosed) return false;
  if (!conversation.entityClosed) return false;
  const { urgent, important, normal } = conversation.unread;
  return urgent + important + normal === 0;
}

function isUnreadOnlyMember(conversation: ConversationListItem, options: FilterOptions): boolean {
  if (totalUnreadBuckets(conversation.unread) <= 0) return false;
  if (conversation.hidden) return false;
  if (conversation.snoozed) return false;
  if (hiddenByClosedEntity(conversation, options)) return false;
  return true;
}

function upsertConversation(
  old: ConversationPages,
  conversation: ConversationListItem,
  insert: boolean,
): ConversationPages {
  const exists = old.pages.some((page) => page.items.some((item) => item.id === conversation.id));
  let changed = false;
  let inserted = exists || !insert;
  const pages = old.pages.map((page, index) => {
    let pageChanged = false;
    const items = page.items.map((item) => {
      if (item.id !== conversation.id) return item;
      if (item === conversation) return item;
      pageChanged = true;
      return conversation;
    });
    if (!inserted && index === 0) {
      inserted = true;
      changed = true;
      return { ...page, items: [conversation, ...items] };
    }
    if (pageChanged) changed = true;
    return pageChanged ? { ...page, items } : page;
  });
  return changed ? { ...old, pages } : old;
}

function removeConversation(old: ConversationPages, conversationId: string): ConversationPages {
  let changed = false;
  const pages = old.pages.map((page) => {
    if (!page.items.some((item) => item.id === conversationId)) return page;
    changed = true;
    return { ...page, items: page.items.filter((item) => item.id !== conversationId) };
  });
  return changed ? { ...old, pages } : old;
}

function scheduleUnreadOnlyInvalidation(queryClient: QueryClient, key: readonly unknown[]): void {
  let timers = invalidateTimers.get(queryClient);
  if (!timers) {
    timers = new Map();
    invalidateTimers.set(queryClient, timers);
  }
  const stamp = JSON.stringify(key);
  if (timers.has(stamp)) return;
  const query = queryClient.getQueryCache().find({ queryKey: key, exact: true });
  if (!query) return;
  const tracker = getFetchTracker(queryClient);
  const scheduledFetch = tracker.completed.get(query) ?? 0;
  const delay = INVALIDATE_DELAY_MS + Math.floor(Math.random() * INVALIDATE_JITTER_MS);
  const timer = setTimeout(() => {
    timers.delete(stamp);
    const current = queryClient.getQueryCache().find({ queryKey: key, exact: true });
    // Пока таймер ждал, по ключу завершился реальный fetch (батчер/другой переспрос) —
    // данные уже свежие. Локальный setQueryData счётчик не двигает и переспрос не отменяет.
    if (!current || (tracker.completed.get(current) ?? 0) !== scheduledFetch) return;
    void queryClient.invalidateQueries({ queryKey: key, exact: true });
  }, delay);
  timers.set(stamp, timer);
}

/**
 * Наблюдает за летящим запросом отфильтрованного списка: после его завершения
 * один раз переспрашивает ключ, чтобы отставший ответ не стёр локальный патч (#2000).
 */
function refetchUnreadOnlyAfterFlight(
  queryClient: QueryClient,
  queryKey: readonly unknown[],
): void {
  const query = queryClient.getQueryCache().find({ queryKey, exact: true });
  if (!query || query.state.fetchStatus !== 'fetching') {
    scheduleUnreadOnlyInvalidation(queryClient, queryKey);
    return;
  }
  let watchers = flightWatchers.get(queryClient);
  if (!watchers) {
    watchers = new Set();
    flightWatchers.set(queryClient, watchers);
  }
  const stamp = JSON.stringify(queryKey);
  if (watchers.has(stamp)) return;
  watchers.add(stamp);
  const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
    if (event.query !== query) return;
    if (query.state.fetchStatus === 'fetching' && event.type !== 'removed') return;
    unsubscribe();
    watchers.delete(stamp);
    if (event.type !== 'removed') scheduleUnreadOnlyInvalidation(queryClient, queryKey);
  });
}

/**
 * Живое членство отфильтрованных списков «Новые» (#2000): приходит каноническая
 * обновлённая строка беседы (после входящего сообщения или квитанции прочтения) —
 * добавляем/обновляем её в подходящих кэшах с `unreadOnly: true` либо убираем,
 * когда непрочитанных не осталось. Активный поиск, список проектов и виртуальный
 * «Без проекта» не угадываются — точечно инвалидируются (только свои ключи и
 * коалесцированно, без синхронного рефетча из WS-пути).
 */
export function syncUnreadOnlyConversationCaches(
  queryClient: QueryClient,
  conversation: ConversationListItem,
  opts: { insert?: boolean } = {},
): void {
  const insert = opts.insert ?? true;
  const queries = queryClient.getQueryCache().findAll({
    predicate: (query) => parseUnreadOnlyKey(query.queryKey) !== null,
  });
  for (const query of queries) {
    const parsed = parseUnreadOnlyKey(query.queryKey);
    if (!parsed) continue;
    if (parsed.family === 'projects') {
      if (affectsProjectsList(conversation)) {
        scheduleUnreadOnlyInvalidation(queryClient, query.queryKey);
      }
      continue;
    }
    if (parsed.family === 'scoped') {
      if (!matchesScope(parsed.scope, conversation)) continue;
    } else if (parsed.projectId === NO_PROJECT_SPACE_ID) {
      if (conversation.type !== parsed.kind || !inNoProjectSpace(queryClient, conversation)) {
        if (conversation.type === parsed.kind) {
          scheduleUnreadOnlyInvalidation(queryClient, query.queryKey);
        }
        continue;
      }
    } else if (conversation.type !== parsed.kind || conversation.project?.id !== parsed.projectId) {
      continue;
    }
    if (hasSearch(parsed.options)) {
      scheduleUnreadOnlyInvalidation(queryClient, query.queryKey);
      continue;
    }
    const fetching = query.state.fetchStatus === 'fetching';
    if (query.state.data === undefined) {
      if (fetching) refetchUnreadOnlyAfterFlight(queryClient, query.queryKey);
      else scheduleUnreadOnlyInvalidation(queryClient, query.queryKey);
      continue;
    }
    if (fetching) refetchUnreadOnlyAfterFlight(queryClient, query.queryKey);
    const include = isUnreadOnlyMember(conversation, parsed.options);
    if (parsed.family === 'project-conversations') {
      const existing = queryClient.getQueryData<ConversationPages>(query.queryKey);
      const present =
        existing?.pages.some((page) => page.items.some((item) => item.id === conversation.id)) ??
        false;
      // Вкладки «Задачи»/«Письма» сортируются сервером (pinned → priority → activity)
      // и пагинируются по offset: отсутствующую строку локально не вставляем.
      if (include && !present) {
        scheduleUnreadOnlyInvalidation(queryClient, query.queryKey);
        continue;
      }
    }
    queryClient.setQueryData<ConversationPages>(query.queryKey, (old) => {
      if (!old || !Array.isArray(old.pages)) return old;
      return include
        ? upsertConversation(old, conversation, insert)
        : removeConversation(old, conversation.id);
    });
  }
}

/** Точечно переспрашивает активные отфильтрованные списки «Новые» (когда строку нельзя пропатчить). */
export function invalidateActiveUnreadOnlyQueries(queryClient: QueryClient): void {
  const queries = queryClient.getQueryCache().findAll({
    predicate: (query) => parseUnreadOnlyKey(query.queryKey) !== null,
  });
  for (const query of queries) {
    scheduleUnreadOnlyInvalidation(queryClient, query.queryKey);
  }
}
