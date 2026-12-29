import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import {
  NO_PROJECT_SPACE_ID,
  totalUnreadBuckets,
  type ConversationListItem,
  type Paginated,
} from '@nodus/contracts';

import type { ConversationScope } from './chat-keys.js';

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
  let found = false;
  let changed = false;
  const pages = old.pages.map((page, index) => {
    let pageChanged = false;
    const items = page.items.map((item) => {
      if (item.id !== conversation.id) return item;
      found = true;
      if (item === conversation) return item;
      pageChanged = true;
      return conversation;
    });
    if (pageChanged) changed = true;
    if (!found && index === 0 && insert) {
      changed = true;
      return { ...page, items: [conversation, ...items] };
    }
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

/**
 * Живое членство отфильтрованных списков «Новые» (#2000): приходит каноническая
 * обновлённая строка беседы (после входящего сообщения или квитанции прочтения) —
 * добавляем/обновляем её в подходящих кэшах с `unreadOnly: true` либо убираем,
 * когда непрочитанных не осталось. Активный поиск, список проектов и виртуальный
 * «Без проекта» не угадываются — точечно инвалидируются (только свои ключи).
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
      void queryClient.invalidateQueries({ queryKey: query.queryKey, exact: true });
      continue;
    }
    if (hasSearch(parsed.options)) {
      void queryClient.invalidateQueries({ queryKey: query.queryKey, exact: true });
      continue;
    }
    if (parsed.family === 'project-conversations' && parsed.projectId === NO_PROJECT_SPACE_ID) {
      void queryClient.invalidateQueries({ queryKey: query.queryKey, exact: true });
      continue;
    }
    if (query.state.data === undefined) continue;
    const include =
      (parsed.family === 'scoped'
        ? matchesScope(parsed.scope, conversation)
        : conversation.type === parsed.kind && conversation.project?.id === parsed.projectId) &&
      isUnreadOnlyMember(conversation, parsed.options);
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
    void queryClient.invalidateQueries({ queryKey: query.queryKey, exact: true });
  }
}
