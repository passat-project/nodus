import type { QueryClient } from '@tanstack/react-query';
import {
  NO_PROJECT_SPACE_ID,
  type ChatMessage,
  type Paginated,
  type ThreadStateList,
} from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';
import { chatKeys } from '../chat/chat-keys.js';
import { cachedConversation } from '../chat/chat-queries.js';
import {
  conversationRowKeys,
  emptyProjectNodeKeys,
  inListCaches,
  targetProjectSpaces,
} from '../chat/conversation-rows.js';
import { applyWsMessageDeleted, handleWsMessageDeleted } from '../chat/deleted-messages-state.js';
import { favoriteKeys } from '../chat/favorites-api.js';
import { shouldInvalidatePinsOnMessageEvent } from '../chat/pin-cache.js';
import { bumpCommentsOnce } from '../tasks/comments-live.js';
import { pushTaskUnreadInvalidations } from '../tasks/task-unread-cache.js';
import type { EchoAwareBatcher } from './echo-batcher.js';
import { pushProjectMessageSent, pushVaultInvalidation } from './socket-invalidation-chat-meta.js';

/** Типы бесед, относящиеся к пространствам проектов / «Без проекта» (исключает `direct` и `group`, #1585). */
const PROJECT_SPACE_CONVERSATION_TYPES = new Set([
  'task',
  'letter',
  'project_channel',
  'project_chat',
  'project_node',
]);

/**
 * Точечная WS-синхронизация открытых пространств проектов, «Без проекта» и
 * связанных вкладок при событиях жизненного цикла беседы (#1585).
 * Коллективные витрины проектов пушатся на ярус `'list'` (800 мс джиттер
 * защищает от синхронного залпа 170 клиентов). Вынесено из `socket-invalidation.ts` (I5).
 */
export function pushProjectSpaceTargets(
  batcher: EchoAwareBatcher,
  queryClient: QueryClient,
  opts: {
    conversationId?: string | null;
    tier?: 'feed' | 'list';
    includeNodesSummary?: boolean;
    fallbackActive?: boolean;
    includeCachedSpaces?: boolean;
    includeProjectsList?: boolean;
    allowUnknownNoProject?: boolean;
  },
): void {
  const tier = opts.tier ?? 'list';
  const spaceIds = targetProjectSpaces(queryClient, opts);
  if (opts.includeProjectsList) {
    batcher.push(chatKeys.projectsLists(), tier);
  }
  for (const spaceId of spaceIds) {
    batcher.push(chatKeys.projectSpaceSummary(spaceId), tier);
    batcher.push(chatKeys.projectConversationsPrefix(spaceId), tier);
    batcher.push(chatKeys.projectFeed(spaceId), tier);
    if (opts.includeNodesSummary && spaceId !== NO_PROJECT_SPACE_ID) {
      batcher.push(chatKeys.projectNodesSummary(spaceId), tier);
    }
  }
}

/** Инвалидация витрин проектов и пустых папок при `chat.conversation_created` (#1585). */
export function pushConversationCreated(
  batcher: EchoAwareBatcher,
  queryClient: QueryClient,
  payload: Record<string, unknown>,
): void {
  batcher.push(chatKeys.conversations(), 'list');
  const convType = typeof payload.type === 'string' ? payload.type : null;
  if (!convType || !PROJECT_SPACE_CONVERSATION_TYPES.has(convType)) {
    return;
  }
  pushProjectSpaceTargets(batcher, queryClient, {
    tier: 'list',
    includeCachedSpaces: true,
    includeNodesSummary: true,
  });
  if (convType === 'project_node') {
    for (const key of emptyProjectNodeKeys(queryClient)) {
      batcher.push(key, 'feed');
    }
  }
}

/** Обновляет витрины беседы и затронутых пространств проектов при изменении/членстве беседы (#186, #1585). */
export function pushConversationLifecycle(
  batcher: EchoAwareBatcher,
  queryClient: QueryClient,
  conversationId: string | null,
  includeMembersKey: boolean,
  payload?: Record<string, unknown>,
  clearLookupNull = false,
): void {
  batcher.push(chatKeys.conversations(), 'list');
  if (conversationId) {
    if (includeMembersKey) batcher.push(chatKeys.members(conversationId), 'feed');
    if (clearLookupNull) {
      // При повторном добавлении в группу/канал снимаем терминальный `null` lookup (#1687).
      const lookupKey = chatKeys.conversationLookup(conversationId);
      if (queryClient.getQueryData(lookupKey) === null) {
        queryClient.removeQueries({ queryKey: lookupKey, exact: true });
      }
    }
    batcher.push(chatKeys.conversation(conversationId), 'feed');
    for (const key of conversationRowKeys(queryClient, conversationId)) {
      batcher.push(key, 'feed');
    }
  }
  // Незнакомые кэшу `direct`/`group`-чаты не должны вызывать рефетч активного `ProjectSpace`:
  // фолбэк на активное пространство включаем только для проектных/сущностных обновлений.
  const isEntityOrProjectEvent =
    payload?.taskChanged === true ||
    payload?.letterChanged === true ||
    typeof payload?.projectId === 'string';
  pushProjectSpaceTargets(batcher, queryClient, {
    conversationId,
    tier: 'list',
    includeNodesSummary: true,
    fallbackActive: isEntityOrProjectEvent,
    allowUnknownNoProject: isEntityOrProjectEvent,
  });
}

/** Инвалидация при редактировании и удалении сообщений в ленте и проектных пространствах (#1585). */
export function pushMessageBodyInvalidation(
  batcher: EchoAwareBatcher,
  queryClient: QueryClient,
  conversationId: string | null,
  payload: Record<string, unknown>,
  deleted: boolean,
): void {
  // Вычисляем до локального патча `applyWsMessageDeleted`, чтобы узнать,
  // входило ли сообщение в текущий кэш закрепов до его удаления (#2060).
  const invalidatePins =
    conversationId !== null &&
    shouldInvalidatePinsOnMessageEvent(queryClient, conversationId, payload);
  let skipFeed = false;
  if (deleted) {
    const messageId = typeof payload.messageId === 'string' ? payload.messageId : '';
    const taskId =
      typeof payload.taskId === 'string' && payload.taskId.length > 0
        ? payload.taskId
        : conversationId
          ? (cachedConversation(queryClient, conversationId)?.task?.id ?? '')
          : '';
    if (taskId && messageId) bumpCommentsOnce(taskId, `deleted:${messageId}`, -1);
    if (taskId) {
      pushTaskUnreadInvalidations(queryClient, batcher, { refetchTaskIdIfUnread: taskId });
    }
    skipFeed = handleWsMessageDeleted(payload.messageId);
    // Локальный патч кэша ленты/тредов/цитат/закрепов по WS (#1956, #2060): выполняется и при `skipFeed`
    // (эхо своей мутации), чтобы цитаты глубже последних 100 сообщений, панель закрепов и надгробие
    // `lastMessage` обновлялись сразу, пока `skipFeed` подавляет только HTTP-рефетч (#1525).
    if (conversationId && messageId && typeof payload.obliterated === 'boolean') {
      applyWsMessageDeleted(queryClient, conversationId, messageId, payload.obliterated);
    }
  }
  if (!skipFeed && conversationId) {
    batcher.push(chatKeys.messages(conversationId), 'feed');
    batcher.push(chatKeys.conversations(), 'list');
    batcher.push(chatKeys.channelThreads(conversationId), 'list');
    if (invalidatePins) {
      batcher.push(chatKeys.pins(conversationId), 'feed');
    }
  }
  pushVaultInvalidation(batcher, queryClient, conversationId, true, true);
  batcher.push(favoriteKeys.all, 'feed');
  if (conversationId) {
    if (deleted) {
      // Удалённое сообщение могло держать непросмотренную реакцию или упоминание (#1845).
      batcher.push(chatKeys.unreadAnchors(conversationId), 'feed');
    }
    batcher.push(chatKeys.conversation(conversationId), 'list');
    for (const key of conversationRowKeys(queryClient, conversationId)) {
      batcher.push(key, 'list');
    }
  }
  pushProjectSpaceTargets(batcher, queryClient, {
    conversationId,
    tier: 'list',
    includeNodesSummary: true,
    allowUnknownNoProject: false,
  });
}

/** Инвалидация при действиях с опросами (`vote`/`closed`/`edited`) и создании веток (#1121, #1585). */
export function pushPollOrThreadInvalidation(
  batcher: EchoAwareBatcher,
  queryClient: QueryClient,
  eventType: string,
  conversationId: string | null,
): void {
  if (!conversationId) return;
  batcher.push(chatKeys.messages(conversationId), 'feed');
  if (eventType === 'chat.thread_created') {
    batcher.push(chatKeys.threadStates(conversationId), 'feed');
    batcher.push(chatKeys.channelThreads(conversationId), 'list');
    for (const key of conversationRowKeys(queryClient, conversationId)) {
      batcher.push(key, 'list');
    }
    pushProjectSpaceTargets(batcher, queryClient, { conversationId, tier: 'list' });
    return;
  }
  batcher.push([...chatKeys.all, 'poll-voters', conversationId], 'feed');
  if (eventType === 'chat.poll_edited' || eventType === 'chat.poll_closed') {
    batcher.push(chatKeys.pins(conversationId), 'feed');
    batcher.push(chatKeys.conversations(), 'list');
    pushProjectSpaceTargets(batcher, queryClient, { conversationId, tier: 'list' });
  }
}

/**
 * Точечно решает, какие списки бесед/проектов инвалидировать при `chat.message_sent` (#1431, #1955):
 * - корневое сообщение с полным DTO в известной незаснузленной беседе → только `unreadSummary`;
 * - ответ в треде канала (`project_channel`) при наличии `threadStates` в кэше:
 *   - свой ответ или наблюдаемый тред уже пропатчены локально в `applySentMessage` → только `unreadSummary` (+ проект);
 *   - подтверждённо ненаблюдаемый чужой ответ без `@упоминания`/реплая на чужой пост → пропускаем
 *     инвалидацию списков бесед и проектов, убирая шторм рефетчей по ~170 участникам общего канала;
 * - иначе безопасный fallback: `chatKeys.conversations()` + `pushProjectMessageSent`.
 */
export function dispatchSentConversationInvalidation(opts: {
  batcher: EchoAwareBatcher;
  queryClient: QueryClient;
  conversationId: string;
  own: boolean;
  threadRootId: string | null;
  msgDto?: {
    replyToId?: string | null;
    reply?: { author?: { id?: string } | null } | null;
    mentionedUserIds?: readonly string[] | null;
  };
}): void {
  const { batcher, queryClient, conversationId, own, threadRootId, msgDto } = opts;
  const cached = cachedConversation(queryClient, conversationId);
  const listed = cached !== undefined && inListCaches(queryClient, conversationId);
  const hasFullDto = Boolean(msgDto) && !(msgDto?.replyToId && !msgDto.reply?.author);

  if (threadRootId === null) {
    if (hasFullDto && listed) {
      if (!own) batcher.push(chatKeys.unreadSummary(), 'list');
    } else {
      batcher.push(chatKeys.conversations(), 'list');
    }
    pushProjectMessageSent(batcher, queryClient, conversationId, cached);
    return;
  }

  if (hasFullDto && listed && cached.type === 'project_channel') {
    if (own) {
      pushProjectMessageSent(batcher, queryClient, conversationId, cached);
      return;
    }
    const states = queryClient.getQueryData<ThreadStateList>(chatKeys.threadStates(conversationId));
    if (states !== undefined) {
      const watched = states.items.some((s) => s.threadRootId === threadRootId && s.watched);
      if (watched) {
        batcher.push(chatKeys.unreadSummary(), 'list');
        pushProjectMessageSent(batcher, queryClient, conversationId, cached);
        return;
      }
      const meId = useAuthStore.getState().user?.id ?? null;
      const mentions = Array.isArray(msgDto?.mentionedUserIds) ? msgDto.mentionedUserIds : [];
      const mentionsOrRepliesMe =
        meId !== null &&
        (mentions.includes(meId) ||
          mentions.includes('all') ||
          (msgDto?.replyToId != null && msgDto.reply?.author?.id === meId));
      const rootMsg = queryClient
        .getQueryData<Paginated<ChatMessage>>(chatKeys.messages(conversationId))
        ?.items.find((m) => m.id === threadRootId);
      // Если пост-корень есть в кэше и он не мой, и меня не упоминали/не реплаили —
      // сервер точно не добавил меня в `thread_participants`, списки бесед и проектов не меняются.
      if (!mentionsOrRepliesMe && rootMsg !== undefined && rootMsg.author.id !== meId) {
        return;
      }
    }
  }

  batcher.push(chatKeys.conversations(), 'list');
  pushProjectMessageSent(batcher, queryClient, conversationId, cached);
}
