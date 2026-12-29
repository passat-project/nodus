import type { QueryClient } from '@tanstack/react-query';
import {
  NO_PROJECT_SPACE_ID,
  totalUnreadBuckets,
  type ChatUnreadSummary,
  type ConversationListItem,
  type ProjectSpaceSummary,
  type UnreadBuckets,
} from '@nodus/contracts';

import { chatKeys } from './chat-keys.js';
import {
  affectedProjectSpaceIds,
  findProjectSpaceIdsByConversation,
  invalidateProjectSpaceDerived,
  isProjectConversationsKey,
} from './conversation-rows.js';

type UnreadBucketKey = keyof UnreadBuckets;

/** Вычитает покомпонентную дельту бакетов непрочитанного, не опуская ниже нуля. */
function subtractBuckets(
  base: UnreadBuckets,
  before: UnreadBuckets,
  after: UnreadBuckets,
  opts: { ignoreQuiet?: boolean } = {},
): UnreadBuckets {
  const delta = (key: UnreadBucketKey) =>
    opts.ignoreQuiet && key === 'quiet' ? 0 : before[key] - after[key];
  return {
    urgent: Math.max(0, base.urgent - delta('urgent')),
    important: Math.max(0, base.important - delta('important')),
    normal: Math.max(0, base.normal - delta('normal')),
    quiet: Math.max(0, base.quiet - delta('quiet')),
  };
}

function addBucket(base: UnreadBuckets, bucket: UnreadBucketKey): UnreadBuckets {
  return { ...base, [bucket]: base[bucket] + 1 };
}

/** Вкладка сводки мессенджера, к которой относится беседа (chat vs projects). */
function summaryTab(conversation: ConversationListItem): 'chats' | 'projects' {
  const isProjectManaged =
    conversation.type === 'project_chat' ||
    conversation.type === 'project_node' ||
    (conversation.type === 'project_channel' && conversation.project != null);
  const inChats =
    conversation.type !== 'task' && conversation.type !== 'letter' && !isProjectManaged;
  return inChats ? 'chats' : 'projects';
}

function hasCachedProjectSpace(queryClient: QueryClient, spaceId: string): boolean {
  return (
    queryClient.getQueryCache().findAll({
      predicate: (q) =>
        q.queryKey[0] === 'chat' && q.queryKey[1] === 'projects' && q.queryKey[2] === spaceId,
    }).length > 0
  );
}

/**
 * Пространство задачи/письма для локальной дельты сводки (#2000): приоритет у
 * кэша списка/ленты, где реально лежит строка (наблюдатель открытого проекта
 * живёт в «Без проекта» несмотря на `project.id`), затем — проектные кэши.
 */
function resolveProjectSpaceId(
  queryClient: QueryClient,
  conversation: ConversationListItem,
): string | null {
  const cached = findProjectSpaceIdsByConversation(queryClient, conversation.id);
  if (cached.includes(NO_PROJECT_SPACE_ID)) return NO_PROJECT_SPACE_ID;
  if (cached[0]) return cached[0];
  const projectId = conversation.project?.id;
  if (!projectId) return NO_PROJECT_SPACE_ID;
  if (!conversation.readOnly) return projectId;
  return hasCachedProjectSpace(queryClient, NO_PROJECT_SPACE_ID) ? NO_PROJECT_SPACE_ID : null;
}

/** Тихий непрочитанный в закрытой задаче/письме не входит в сводку (как в SQL). */
function quietExcludedFromSummary(
  conversation: ConversationListItem,
  bucket: UnreadBucketKey,
): boolean {
  return (
    bucket === 'quiet' &&
    (conversation.type === 'task' || conversation.type === 'letter') &&
    conversation.entityClosed === true
  );
}

/**
 * Локальный +1 к сводке мессенджера при входящем сообщении (#2000) — тот же
 * классификатор бакета, что у серверного `UNREAD_BUCKETS_LATERAL`, без ожидания
 * 800-мс яруса инвалидации. Для задач/писем проекта обновляется и
 * `projectSpaceSummary`, чтобы кнопка «Новые» и бейджи вкладок появлялись сразу.
 */
export function addIncomingUnreadToSummaries(
  queryClient: QueryClient,
  conversation: ConversationListItem,
  bucket: UnreadBucketKey,
): void {
  if (
    conversation.hidden ||
    conversation.snoozed ||
    quietExcludedFromSummary(conversation, bucket)
  ) {
    return;
  }
  const tab = summaryTab(conversation);
  queryClient.setQueryData<ChatUnreadSummary>(chatKeys.unreadSummary(), (old) => {
    if (!old) return old;
    return {
      chats: tab === 'chats' ? addBucket(old.chats, bucket) : old.chats,
      projects: tab === 'projects' ? addBucket(old.projects, bucket) : old.projects,
      total: addBucket(old.total, bucket),
    };
  });
  if (tab !== 'projects') return;
  if (conversation.type !== 'task' && conversation.type !== 'letter') return;
  const spaceId = resolveProjectSpaceId(queryClient, conversation);
  if (!spaceId) return;
  queryClient.setQueryData<ProjectSpaceSummary>(chatKeys.projectSpaceSummary(spaceId), (old) => {
    if (!old) return old;
    return conversation.type === 'task'
      ? { ...old, tasksUnread: addBucket(old.tasksUnread, bucket) }
      : { ...old, lettersUnread: addBucket(old.lettersUnread, bucket) };
  });
}

/** Локальная дельта сводки пространства проекта при прочтении задачи/письма. */
function adjustProjectSpaceSummaryOnRead(
  queryClient: QueryClient,
  before: ConversationListItem,
  after: UnreadBuckets,
): void {
  if (before.snoozed) return;
  if (before.type !== 'task' && before.type !== 'letter') return;
  const spaceId = resolveProjectSpaceId(queryClient, before);
  if (!spaceId) return;
  queryClient.setQueryData<ProjectSpaceSummary>(chatKeys.projectSpaceSummary(spaceId), (old) => {
    if (!old) return old;
    const prev = before.unread;
    const ignoreQuiet = before.entityClosed === true;
    return before.type === 'task'
      ? {
          ...old,
          tasksUnread: subtractBuckets(old.tasksUnread, prev, after, { ignoreQuiet }),
        }
      : {
          ...old,
          lettersUnread: subtractBuckets(old.lettersUnread, prev, after, { ignoreQuiet }),
        };
  });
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
  const inChats = summaryTab(before) === 'chats';
  const inProjects = !inChats;

  if (changed && !before.snoozed) {
    const ignoreQuiet =
      (before.type === 'task' || before.type === 'letter') && before.entityClosed === true;
    queryClient.setQueryData<ChatUnreadSummary>(chatKeys.unreadSummary(), (old) => {
      if (!old) return old;
      return {
        chats: inChats ? subtractBuckets(old.chats, prev, after, { ignoreQuiet }) : old.chats,
        projects: inProjects
          ? subtractBuckets(old.projects, prev, after, { ignoreQuiet })
          : old.projects,
        total: subtractBuckets(old.total, prev, after, { ignoreQuiet }),
      };
    });
    adjustProjectSpaceSummaryOnRead(queryClient, before, after);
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
