import type { BatchDeleteMessagesResult, ChatMessage } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { api } from '../api-client.js';
import { chatKeys } from './chat-keys.js';
import { invalidateChatConversationMutation } from './conversation-list-invalidation.js';
import {
  addPendingDeletes,
  markMessagesDeleted,
  patchConversationLastMessageOnDelete,
  removePendingDeletes,
  unmarkMessagesDeleted,
} from './deleted-messages-state.js';
import {
  cachedHasLiveReplies,
  collectLiveReplyTargetIds,
  mapMessage,
  mapMessagesBatch,
  predictTombstone,
  restoreSnapshot,
  snapshotMessages,
  upsertMessage,
} from './message-cache.js';
import { prunePinsInCache } from './pin-cache.js';

/** Удаление: conversationId — В ПЕРЕМЕННЫХ мутации, не в замыкании хука.
 *  Хост диалога закрывается сразу после mutate() (request → null), и TanStack
 *  берёт mutationFn из опций ПОСЛЕДНЕГО рендера — замыкание с пустым id
 *  давало DELETE /conversations//messages/… 404 (баг скриншот-прогона 24.09). */
export function useDeleteMessage() {
  const qc = useQueryClient();
  return useMutation({
    /** 204 — живых ответов нет (бесследно); 200 + надгробие — есть ответы. */
    mutationFn: (vars: { conversationId: string; messageId: string }) =>
      api<ChatMessage | undefined>(
        `/chat/conversations/${vars.conversationId}/messages/${vars.messageId}`,
        { method: 'DELETE' },
      ),

    onMutate: (vars) => {
      // Отмена текущих запросов без `await`, чтобы оптимистичное удаление и выход
      // из режима выделения попали в один React-коммит без промежуточного скачка (#1525).
      void qc.cancelQueries({ queryKey: chatKeys.messages(vars.conversationId) });
      void qc.cancelQueries({ queryKey: chatKeys.pins(vars.conversationId) });
      const snapshot = snapshotMessages(qc, vars.conversationId);
      const { previous: pinsSnapshot, removed: pinsRemoved } = prunePinsInCache(
        qc,
        vars.conversationId,
        new Set([vars.messageId]),
      );
      const willBeTombstone = cachedHasLiveReplies(qc, vars.conversationId, vars.messageId);
      addPendingDeletes([vars.messageId]);
      if (!willBeTombstone) markMessagesDeleted([vars.messageId]);
      mapMessage(qc, vars.conversationId, vars.messageId, (m) =>
        willBeTombstone ? predictTombstone(m) : null,
      );
      const rollbackLastMessage = !willBeTombstone
        ? patchConversationLastMessageOnDelete(qc, vars.conversationId, new Set([vars.messageId]))
        : undefined;
      return { snapshot, rollbackLastMessage, pinsSnapshot, pinsRemoved };
    },

    onError: (_error, vars, context) => {
      // `removePendingDeletes` вызывается один раз в `onSettled` (без двойного декремента ref-count).
      unmarkMessagesDeleted([vars.messageId]);
      if (context) {
        restoreSnapshot(qc, context.snapshot);
        if (context.pinsRemoved) {
          qc.setQueryData(chatKeys.pins(vars.conversationId), context.pinsSnapshot);
        }
        context.rollbackLastMessage?.();
      }
      toast.error(ui.common.saveError);
    },

    onSuccess: (server, vars) => {
      if (server) {
        // Сохраняем пометку `recentlyDeleted` и для надгробия (#1956), чтобы устаревший
        // in-flight GET /conversations или запоздалое WS-эхо не вернули живой текст.
        markMessagesDeleted([vars.messageId]);
        // Надгробие ответа в треде не является живым ответом для превью/сортировки канала
        // (`LAST_MESSAGE_JOIN` фильтрует `r.deleted_at IS NULL`) — откатываем превью (#1955).
        if (server.threadRootId !== null) {
          patchConversationLastMessageOnDelete(qc, vars.conversationId, new Set([vars.messageId]));
        }
        upsertMessage(qc, vars.conversationId, server);
      } else {
        markMessagesDeleted([vars.messageId]);
        patchConversationLastMessageOnDelete(qc, vars.conversationId, new Set([vars.messageId]));
      }
    },

    onSettled: (_data, _error, vars) => {
      removePendingDeletes([vars.messageId]);
      void qc.invalidateQueries({ queryKey: chatKeys.messages(vars.conversationId) });
      invalidateChatConversationMutation(qc, vars.conversationId);
      void qc.invalidateQueries({ queryKey: chatKeys.pins(vars.conversationId) });
    },
  });
}

export function useBatchDeleteMessages() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: { conversationId: string; messageIds: string[] }) =>
      api<BatchDeleteMessagesResult>(
        `/chat/conversations/${vars.conversationId}/messages/batch-delete`,
        { method: 'POST', body: { messageIds: vars.messageIds } },
      ),

    onMutate: (vars) => {
      // Синхронное пакетное удаление одним проходом кэша (#1525): без 20–30
      // каскадных обновлений и без промежуточных WS-рефечей посреди серверного цикла.
      void qc.cancelQueries({ queryKey: chatKeys.messages(vars.conversationId) });
      void qc.cancelQueries({ queryKey: chatKeys.pins(vars.conversationId) });
      const snapshot = snapshotMessages(qc, vars.conversationId);
      const idSet = new Set(vars.messageIds);
      const { previous: pinsSnapshot, removed: pinsRemoved } = prunePinsInCache(
        qc,
        vars.conversationId,
        idSet,
      );
      const repliedTargets = collectLiveReplyTargetIds(qc, vars.conversationId);
      const removedIds = vars.messageIds.filter((id) => !repliedTargets.has(id));
      addPendingDeletes(vars.messageIds);
      markMessagesDeleted(removedIds);
      mapMessagesBatch(qc, vars.conversationId, idSet, (m) =>
        repliedTargets.has(m.id) ? predictTombstone(m) : null,
      );
      const rollbackLastMessage =
        removedIds.length > 0
          ? patchConversationLastMessageOnDelete(qc, vars.conversationId, new Set(removedIds))
          : undefined;
      return { snapshot, rollbackLastMessage, pinsSnapshot, pinsRemoved };
    },

    onError: (_error, vars, context) => {
      // `removePendingDeletes` вызывается один раз в `onSettled` (без двойного декремента ref-count).
      unmarkMessagesDeleted(vars.messageIds);
      if (context) {
        restoreSnapshot(qc, context.snapshot);
        if (context.pinsRemoved) {
          qc.setQueryData(chatKeys.pins(vars.conversationId), context.pinsSnapshot);
        }
        context.rollbackLastMessage?.();
      }
      toast.error(ui.common.saveError);
    },

    onSuccess: (result, vars) => {
      // Сервер — истина: прогноз (по кэшу окна) может разойтись с ответами
      // вне загруженного окна.
      if (result.removed.length > 0) {
        markMessagesDeleted(result.removed);
        const removedSet = new Set(result.removed);
        mapMessagesBatch(qc, vars.conversationId, removedSet, () => null);
        patchConversationLastMessageOnDelete(qc, vars.conversationId, removedSet);
      }
      if (result.tombstones.length > 0) {
        // Сохраняем пометку `recentlyDeleted` и для надгробий (#1956), чтобы устаревший
        // рефетч списка бесед не перезатёр надгробие живым текстом.
        markMessagesDeleted(result.tombstones.map((m) => m.id));
        const threadTombstoneIds: string[] = [];
        for (const tombstone of result.tombstones) {
          if (tombstone.threadRootId !== null) threadTombstoneIds.push(tombstone.id);
          upsertMessage(qc, vars.conversationId, tombstone);
        }
        if (threadTombstoneIds.length > 0) {
          patchConversationLastMessageOnDelete(
            qc,
            vars.conversationId,
            new Set(threadTombstoneIds),
          );
        }
      }
    },

    onSettled: (_data, _error, vars) => {
      removePendingDeletes(vars.messageIds);
      void qc.invalidateQueries({ queryKey: chatKeys.messages(vars.conversationId) });
      invalidateChatConversationMutation(qc, vars.conversationId);
      void qc.invalidateQueries({ queryKey: chatKeys.pins(vars.conversationId) });
    },
  });
}
