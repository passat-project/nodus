import type { BatchDeleteMessagesResult, ChatMessage } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { api } from '../api-client.js';
import { chatKeys } from './chat-keys.js';
import { invalidateConversationLists } from './conversation-list-invalidation.js';
import {
  addPendingDeletes,
  markMessagesDeleted,
  patchConversationLastMessageOnDelete,
  removePendingDeletes,
  unmarkMessagesDeleted,
} from './deleted-messages-state.js';
import {
  cachedHasLiveReplies,
  mapMessage,
  mapMessagesBatch,
  predictTombstone,
  restoreSnapshot,
  snapshotMessages,
  upsertMessage,
} from './message-cache.js';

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
      const snapshot = snapshotMessages(qc, vars.conversationId);
      const willBeTombstone = cachedHasLiveReplies(qc, vars.conversationId, vars.messageId);
      addPendingDeletes([vars.messageId]);
      if (!willBeTombstone) markMessagesDeleted([vars.messageId]);
      mapMessage(qc, vars.conversationId, vars.messageId, (m) =>
        willBeTombstone ? predictTombstone(m) : null,
      );
      if (!willBeTombstone) {
        patchConversationLastMessageOnDelete(qc, vars.conversationId, new Set([vars.messageId]));
      }
      return { snapshot };
    },

    onError: (_error, vars, context) => {
      removePendingDeletes([vars.messageId]);
      unmarkMessagesDeleted([vars.messageId]);
      if (context) restoreSnapshot(qc, context.snapshot);
      toast.error(ui.common.saveError);
    },

    onSuccess: (server, vars) => {
      if (server) {
        // Сервер оставил надгробие — снимаем пометку бесследного удаления.
        unmarkMessagesDeleted([vars.messageId]);
        upsertMessage(qc, vars.conversationId, server);
      } else {
        markMessagesDeleted([vars.messageId]);
        patchConversationLastMessageOnDelete(qc, vars.conversationId, new Set([vars.messageId]));
      }
    },

    onSettled: (_data, _error, vars) => {
      removePendingDeletes([vars.messageId]);
      void qc.invalidateQueries({ queryKey: chatKeys.messages(vars.conversationId) });
      void invalidateConversationLists(qc);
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
      const snapshot = snapshotMessages(qc, vars.conversationId);
      const idSet = new Set(vars.messageIds);
      const removedIds: string[] = [];
      for (const id of vars.messageIds) {
        if (!cachedHasLiveReplies(qc, vars.conversationId, id)) removedIds.push(id);
      }
      addPendingDeletes(vars.messageIds);
      markMessagesDeleted(removedIds);
      mapMessagesBatch(qc, vars.conversationId, idSet, (m) =>
        cachedHasLiveReplies(qc, vars.conversationId, m.id) ? predictTombstone(m) : null,
      );
      if (removedIds.length > 0) {
        patchConversationLastMessageOnDelete(qc, vars.conversationId, new Set(removedIds));
      }
      return { snapshot };
    },

    onError: (_error, vars, context) => {
      removePendingDeletes(vars.messageIds);
      unmarkMessagesDeleted(vars.messageIds);
      if (context) restoreSnapshot(qc, context.snapshot);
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
        unmarkMessagesDeleted(result.tombstones.map((m) => m.id));
        for (const tombstone of result.tombstones) {
          upsertMessage(qc, vars.conversationId, tombstone);
        }
      }
    },

    onSettled: (_data, _error, vars) => {
      removePendingDeletes(vars.messageIds);
      void qc.invalidateQueries({ queryKey: chatKeys.messages(vars.conversationId) });
      void invalidateConversationLists(qc);
      void qc.invalidateQueries({ queryKey: chatKeys.pins(vars.conversationId) });
    },
  });
}
