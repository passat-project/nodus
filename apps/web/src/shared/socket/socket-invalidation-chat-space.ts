import type { QueryClient } from '@tanstack/react-query';
import { NO_PROJECT_SPACE_ID } from '@nodus/contracts';

import { chatKeys } from '../chat/chat-keys.js';
import { cachedConversation } from '../chat/chat-queries.js';
import {
  conversationRowKeys,
  emptyProjectNodeKeys,
  targetProjectSpaces,
} from '../chat/conversation-rows.js';
import { applyWsMessageDeleted, handleWsMessageDeleted } from '../chat/deleted-messages-state.js';
import { favoriteKeys } from '../chat/favorites-api.js';
import { bumpCommentsOnce } from '../tasks/comments-live.js';
import type { EchoAwareBatcher } from './echo-batcher.js';
import { pushVaultInvalidation } from './socket-invalidation-chat-meta.js';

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
  let skipFeed = false;
  if (deleted) {
    const messageId = typeof payload.messageId === 'string' ? payload.messageId : '';
    const taskId = conversationId ? cachedConversation(queryClient, conversationId)?.task?.id : '';
    if (taskId && messageId) bumpCommentsOnce(taskId, `deleted:${messageId}`, -1);
    skipFeed = handleWsMessageDeleted(payload.messageId);
    // Локальный патч кэша ленты/тредов/цитат по WS (#1956): выполняется и при `skipFeed`
    // (эхо своей мутации), чтобы цитаты глубже последних 100 сообщений и надгробие
    // `lastMessage` обновлялись сразу, пока `skipFeed` подавляет только HTTP-рефетч (#1525).
    if (conversationId && messageId && typeof payload.obliterated === 'boolean') {
      applyWsMessageDeleted(queryClient, conversationId, messageId, payload.obliterated);
    }
  }
  if (!skipFeed && conversationId) {
    batcher.push(chatKeys.messages(conversationId), 'feed');
    batcher.push(chatKeys.conversations(), 'list');
    batcher.push(chatKeys.channelThreads(conversationId), 'list');
  }
  pushVaultInvalidation(batcher, queryClient, conversationId, true, true);
  batcher.push(favoriteKeys.all, 'feed');
  if (conversationId) {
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
