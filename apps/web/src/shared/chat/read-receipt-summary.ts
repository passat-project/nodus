import type { QueryClient } from '@tanstack/react-query';
import {
  totalUnreadBuckets,
  type ChatUnreadSummary,
  type ConversationListItem,
  type UnreadBuckets,
} from '@nodus/contracts';

import { chatKeys } from './chat-keys.js';
import {
  affectedProjectSpaceIds,
  invalidateProjectSpaceDerived,
  isProjectConversationsKey,
} from './conversation-rows.js';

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

/**
 * Сводка 2 непересекающихся вкладок (`chats` + `projects` = `total`) — точной разницей по бакетам (#456, #1510).
 * Для квитанции треда канала (где список не патчится синхронно) и при нулевой дельте на ненулевой
 * сводке дополнительно инвалидируется `unreadSummary`, чтобы счётчики на рейке/вкладке не залипали (#1677).
 */
export function adjustSummary(
  queryClient: QueryClient,
  before: ConversationListItem,
  after: UnreadBuckets,
  movedForward = false,
  threadRootId?: string | null,
  suppressEchoInvalidation = false,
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
  // Не дублируем инвалидации на собственное WS-эхо (suppressEchoInvalidation) и на уже пустой сводке (#1677).
  const needsChannelThreadRefresh =
    isChannelThread && !suppressEchoInvalidation && (summaryData === undefined || bucketHasUnread);
  // Кэш списка для ответов в треде канала обновляется отложенно (без патча в ws-apply),
  // поэтому локальная дельта может не совпадать со сводкой — перечитываем сводку с сервера.
  if (
    !before.snoozed &&
    !suppressEchoInvalidation &&
    (needsChannelThreadRefresh ||
      (!changed && (movedForward || Boolean(threadRootId)) && bucketHasUnread))
  ) {
    void queryClient.invalidateQueries({ queryKey: chatKeys.unreadSummary() });
  }

  if (inProjects && (changed || movedForward || needsChannelThreadRefresh)) {
    void queryClient.invalidateQueries({ queryKey: chatKeys.projectsLists() });
    for (const spaceId of affectedProjectSpaceIds(queryClient, before.id, before)) {
      invalidateProjectSpaceDerived(queryClient, spaceId);
    }
  }
}

/** Предикат всех кэшей бесед: `chatKeys.conversations()` (кроме сводки `unread-summary`) + списки задач/писем пространств проектов. */
export function isConversationRowCache(queryKey: readonly unknown[]): boolean {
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
