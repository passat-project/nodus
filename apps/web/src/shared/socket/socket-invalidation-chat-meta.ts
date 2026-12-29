import type { QueryClient } from '@tanstack/react-query';
import {
  CHAT_EVENTS,
  NO_PROJECT_SPACE_ID,
  chatVoiceTranscribedPayloadSchema,
} from '@nodus/contracts';

import { lettersKeys } from '../api/letters-keys.js';
import { chatKeys } from '../chat/chat-keys.js';
import {
  activeProjectSpaceIds,
  affectedProjectSpaceIds,
  cachedConversation,
  conversationRowKeys,
  emptyProjectNodeKeys,
} from '../chat/conversation-rows.js';
import { favoriteKeys } from '../chat/favorites-api.js';
import { stickerKeys } from '../chat/sticker-api.js';
import { vaultKeys } from '../chat/vault-api.js';
import {
  applyVoiceTranscribedEvent,
  scheduleVoiceTranscriptLookup,
} from '../chat/voice/ws-apply-voice.js';
import { notificationsKeys } from '../notifications-keys.js';
import { pushTaskUnreadInvalidations } from '../tasks/task-unread-cache.js';
import type { EchoAwareBatcher } from './echo-batcher.js';
import { handleConversationDeleted } from './socket-domain-invalidation.js';

/**
 * Обрабатывает вспомогательные события избранного, стикеров и журнала уведомлений (#1431).
 * Вынесено из `socket-invalidation.ts` для соблюдения лимита строк I5.
 * Возвращает `true`, если событие обработано.
 */
export function dispatchChatMetaInvalidation(
  batcher: EchoAwareBatcher,
  queryClient: QueryClient,
  eventType: string,
  payload: Record<string, unknown>,
): boolean {
  switch (eventType) {
    case CHAT_EVENTS.VOICE_TRANSCRIBED: {
      // Расшифровка голосового (#1241, #1711): при `ready` без `transcriptText`
      // точечно дотягиваем сообщение через `/messages/lookup` с fallback на батч-инвалидацию.
      const parsed = chatVoiceTranscribedPayloadSchema.safeParse(payload);
      if (!parsed.success) return true;
      const {
        conversationId: cid,
        messageId,
        attachmentId,
        transcriptStatus,
        transcriptText,
      } = parsed.data;
      if (transcriptText === undefined && transcriptStatus === 'ready') {
        scheduleVoiceTranscriptLookup(
          queryClient,
          { conversationId: cid, messageId, attachmentId },
          () => batcher.push(chatKeys.messages(cid), 'list'),
        );
      } else {
        applyVoiceTranscribedEvent(queryClient, {
          conversationId: cid,
          messageId,
          attachmentId,
          transcriptStatus,
          transcriptText: transcriptText ?? null,
        });
      }
      return true;
    }
    case CHAT_EVENTS.CONVERSATION_DELETED:
      handleConversationDeleted(
        queryClient,
        batcher,
        typeof payload.conversationId === 'string' ? payload.conversationId : null,
      );
      return true;
    case 'chat.favorite_added':
      // Личное состояние (#171) + активность: новая звезда поднимает «Избранное» в списке бесед (#215).
      batcher.push(favoriteKeys.all, 'feed');
      batcher.push(chatKeys.conversations(), 'list');
      return true;
    case 'chat.favorite_removed':
    case 'chat.favorite_updated':
      // Снятие/изменение закладки меняет активность «Избранного» в списке бесед (#215, #1585).
      batcher.push(favoriteKeys.all, 'feed');
      batcher.push(chatKeys.conversations(), 'list');
      return true;
    case 'chat.sticker_pack_created':
    case 'chat.sticker_pack_updated':
    case 'chat.sticker_pack_deleted':
    case 'chat.sticker_added':
    case 'chat.sticker_removed':
    case 'chat.sticker_pack_installed':
    case 'chat.sticker_pack_uninstalled':
      batcher.push(stickerKeys.packs(), 'feed');
      if (typeof payload.packId === 'string') {
        batcher.push(stickerKeys.pack(payload.packId), 'feed');
      }
      return true;
    case 'notification.dispatch_requested': {
      batcher.push(notificationsKeys.all, 'feed');
      const snapshot = payload.snapshot as { kind?: unknown; sourceId?: unknown } | undefined;
      if (snapshot?.kind === 'letter.arrived') {
        batcher.push(lettersKeys.lists(), 'feed');
        if (typeof snapshot.sourceId === 'string') {
          batcher.push(lettersKeys.detail(snapshot.sourceId), 'feed');
        }
      }
      return true;
    }
    case 'notification.read':
      batcher.push(notificationsKeys.all, 'feed');
      return true;
    case CHAT_EVENTS.ATTACHMENTS_PURGED: {
      // Файл удалён администратором хранилища (#1238): лента, витрина и избранное
      // беседы перечитываются, чтобы показать заглушку «Файл удалён администратором».
      const conversationId =
        typeof payload.conversationId === 'string' ? payload.conversationId : null;
      if (conversationId) {
        batcher.push(chatKeys.messages(conversationId), 'feed');
        batcher.push(vaultKeys.counts(conversationId), 'feed');
        batcher.push([...vaultKeys.all, 'list', conversationId], 'feed');
        const projectId = cachedConversation(queryClient, conversationId)?.project?.id ?? null;
        if (projectId) {
          batcher.push(vaultKeys.projectCounts(projectId), 'list');
          batcher.push([...vaultKeys.all, 'project-list', projectId], 'list');
        } else {
          // Редкая очистка файла администратором при неизвестной беседе: обновляем только проектные витрины.
          batcher.push([...vaultKeys.all, 'project-counts'], 'list');
          batcher.push([...vaultKeys.all, 'project-list'], 'list');
        }
      }
      batcher.push(favoriteKeys.all, 'feed');
      if (Array.isArray(payload.fileIds)) {
        for (const id of payload.fileIds) {
          if (typeof id === 'string') batcher.push(['files', id], 'feed');
        }
      }
      return true;
    }
    case 'chat.project_activity': {
      // Живая активность в неконфиденциальной ветке проекта (#456, #1510):
      // точечно обновляем список проектов и ключи затронутого `projectId` без ковровой инвалидации витрин/unreadSummary.
      const projectId = typeof payload.projectId === 'string' ? payload.projectId : null;
      batcher.push(chatKeys.projectsLists(), 'list');
      if (projectId) {
        batcher.push(chatKeys.projectFeed(projectId), 'list');
        batcher.push(chatKeys.projectNodesSummary(projectId), 'list');
        batcher.push(chatKeys.projectSpaceSummary(projectId), 'list');
        batcher.push(chatKeys.projectConversationsPrefix(projectId), 'list');
        for (const key of emptyProjectNodeKeys(queryClient, projectId)) {
          batcher.push(key, 'feed');
        }
      }
      return true;
    }
    case CHAT_EVENTS.USER_STATE_CHANGED: {
      // Синхронизация личных настроек (muted/pinned/snoozed/hidden/following) между вкладками (#1511).
      const projectId = typeof payload.projectId === 'string' ? payload.projectId : null;
      const conversationId =
        typeof payload.conversationId === 'string' ? payload.conversationId : null;
      batcher.push(chatKeys.unreadSummary(), 'list');
      batcher.push(chatKeys.conversations(), 'list');
      batcher.push(chatKeys.projectsLists(), 'list');
      if (projectId) {
        batcher.push(chatKeys.byProject(projectId), 'list');
        batcher.push(chatKeys.byProjectChat(projectId), 'list');
        batcher.push([...chatKeys.conversations(), 'project-node', projectId], 'list');
        batcher.push(chatKeys.projectFeed(projectId), 'list');
        batcher.push(chatKeys.projectSpaceSummary(projectId), 'list');
        batcher.push(chatKeys.projectConversationsPrefix(projectId), 'list');
        batcher.push(chatKeys.projectNodesSummary(projectId), 'list');
      }
      if (conversationId) {
        batcher.push(chatKeys.conversation(conversationId), 'list');
        for (const key of conversationRowKeys(queryClient, conversationId)) {
          batcher.push(key, 'list');
        }
        const cached = cachedConversation(queryClient, conversationId);
        // Переключение `snoozed` на чате задачи меняет счётчик «Требует внимания» и бейдж задачи (#2028).
        if (!cached || cached.type === 'task') {
          pushTaskUnreadInvalidations(queryClient, batcher, {
            refetchTaskId: cached?.task?.id,
          });
        }
        for (const spaceId of affectedProjectSpaceIds(queryClient, conversationId, cached)) {
          batcher.push(chatKeys.projectFeed(spaceId), 'list');
          batcher.push(chatKeys.projectSpaceSummary(spaceId), 'list');
          batcher.push(chatKeys.projectConversationsPrefix(spaceId), 'list');
          if (spaceId !== NO_PROJECT_SPACE_ID && (!cached || cached.type === 'project_node')) {
            batcher.push(chatKeys.projectNodesSummary(spaceId), 'list');
          }
        }
      }
      return true;
    }
    default:
      return false;
  }
}

/** Точечная инвалидация витрины беседы и (при известном проекте) агрегированной витрины проекта (PERF-14). */
export function pushVaultInvalidation(
  batcher: EchoAwareBatcher,
  queryClient: QueryClient,
  conversationId: string | null,
  includeProjectVault = true,
  fallbackAllProjects = false,
): void {
  if (!conversationId) return;
  batcher.push(vaultKeys.counts(conversationId), 'feed');
  batcher.push([...vaultKeys.all, 'list', conversationId], 'feed');
  if (!includeProjectVault) return;
  const projectId = cachedConversation(queryClient, conversationId)?.project?.id ?? null;
  if (projectId) {
    batcher.push(vaultKeys.projectCounts(projectId), 'list');
    batcher.push([...vaultKeys.all, 'project-list', projectId], 'list');
  } else if (fallbackAllProjects) {
    batcher.push([...vaultKeys.all, 'project-counts'], 'list');
    batcher.push([...vaultKeys.all, 'project-list'], 'list');
  }
}

/** Точечная инвалидация пространств проектов и «Без проекта» при `chat.message_sent` (#1510, #1511).
 *  Покрывает внепроектные задачи/письма, сторонних наблюдателей открытых проектов в `no-project`
 *  и конфиденциальные задачи/письма внутри проекта (по которым сервер не шлёт `chat.project_activity`). */
export function pushProjectMessageSent(
  batcher: EchoAwareBatcher,
  queryClient: QueryClient,
  conversationId: string,
  cached: ReturnType<typeof cachedConversation>,
): void {
  if (!cached || cached.project !== null || cached.type === 'task' || cached.type === 'letter') {
    batcher.push(chatKeys.projectsLists(), 'list');
    const spaceIds = new Set(affectedProjectSpaceIds(queryClient, conversationId, cached));
    // Если беседа ещё не в кэше (например, новая/конфиденциальная задача открытого проекта без `chat.project_activity`),
    // точечно обновляем активное сейчас в UI пространство проекта (≤ 1).
    if (!cached) {
      for (const id of activeProjectSpaceIds(queryClient)) spaceIds.add(id);
    }
    for (const spaceId of spaceIds) {
      batcher.push(chatKeys.projectSpaceSummary(spaceId), 'list');
      batcher.push(chatKeys.projectConversationsPrefix(spaceId), 'list');
      batcher.push(chatKeys.projectFeed(spaceId), 'list');
      if (spaceId !== NO_PROJECT_SPACE_ID) {
        batcher.push(chatKeys.projectNodesSummary(spaceId), 'list');
      }
    }
  }
}
