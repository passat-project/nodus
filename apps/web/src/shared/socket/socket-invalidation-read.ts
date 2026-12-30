import type { QueryClient } from '@tanstack/react-query';
import type { ConversationUnreadAnchors } from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';
import { lettersKeys } from '../api/letters-keys.js';
import { chatKeys } from '../chat/chat-keys.js';
import { cachedConversation } from '../chat/chat-queries.js';
import {
  prepareForeignReadEvent,
  type ReadReceiptCoalescer,
} from '../chat/read-receipt-coalescer.js';
import { applyReadEvent } from '../chat/ws-apply.js';
import { hasCachedMessages } from '../chat/ws-apply-read-by.js';
import { patchTaskUnreadInCache, pushTaskUnreadInvalidations } from '../tasks/task-unread-cache.js';
import type { EchoAwareBatcher } from './echo-batcher.js';
import { syncOwnRead } from './read-sync.js';

/**
 * Обработка WS-события `chat.message_read` (#771, #1569):
 * - своё прочтение применяется немедленно (счётчик, свой `readBy`, догон бейджа,
 *   и fallback-инвалидация ленты, если беседы нет в кэше списка);
 * - чужое прочтение коалесируется в буфере `readCoalescer` (~180 мс) для одного
 *   ререндера на пачку читателей; при отсутствии читателя/кэша — стандартный рефетч.
 */
export function dispatchMessageReadInvalidation({
  queryClient,
  batcher,
  readCoalescer,
  conversationId,
  payload,
  push,
}: {
  queryClient: QueryClient;
  batcher: EchoAwareBatcher;
  readCoalescer: ReadReceiptCoalescer;
  conversationId: string | null;
  payload: Record<string, unknown>;
  push: (
    batcher: EchoAwareBatcher,
    cid: string | null,
    key: 'messages' | 'states' | 'pins',
  ) => void;
}): void {
  const own = payload.userId === useAuthStore.getState().user?.id;
  if (own) {
    applyReadEvent(queryClient, payload as never);
    if (conversationId && typeof payload.upToSeq === 'number') {
      const convType = cachedConversation(queryClient, conversationId)?.type;
      const isChannelThread =
        Boolean(payload.threadRootId) && (!convType || convType === 'project_channel');
      if (!isChannelThread) {
        const parsedReadAt =
          typeof payload.readAt === 'string' ? Date.parse(payload.readAt) : Number.NaN;
        syncOwnRead(
          conversationId,
          payload.upToSeq,
          Number.isNaN(parsedReadAt) ? undefined : parsedReadAt,
        );
      }
      push(batcher, conversationId, 'states');
      // Собственное прочтение инвалидирует якоря только если в беседе были или остались упоминания (perf #1845).
      const cachedAnchors = queryClient.getQueryData<ConversationUnreadAnchors>(
        chatKeys.unreadAnchors(conversationId),
      );
      const cachedMentions =
        cachedConversation(queryClient, conversationId)?.unreadMentionsCount ?? 0;
      const payloadMentions =
        typeof payload.unreadMentionsCount === 'number' ? payload.unreadMentionsCount : 0;
      if ((cachedAnchors?.mentions.length ?? 0) > 0 || cachedMentions > 0 || payloadMentions > 0) {
        batcher.push(chatKeys.unreadAnchors(conversationId), 'feed');
      }
      if (payload.threadRootId !== null && payload.threadRootId !== undefined) {
        batcher.push(chatKeys.channelThreads(conversationId), 'list');
      }
      if (
        !cachedConversation(queryClient, conversationId) &&
        hasCachedMessages(queryClient, conversationId)
      ) {
        push(batcher, conversationId, 'messages');
      }
    }
  } else {
    const prepared = prepareForeignReadEvent(queryClient, payload as never);
    if (prepared) {
      readCoalescer.enqueue(prepared);
    } else if (conversationId) {
      // #1880: при адресной доставке автору закрытой беседы (`notifyAuthorId`) кэша
      // ленты нет — `patchConversationReadAt` уже обновил двойную галочку в списке,
      // лишние инвалидации `messages` и `states` не нужны.
      if (hasCachedMessages(queryClient, conversationId)) {
        push(batcher, conversationId, 'messages');
      }
      if (payload.threadRootId != null) {
        push(batcher, conversationId, 'states');
        if (payload.threadRootId !== null && payload.threadRootId !== undefined) {
          batcher.push(chatKeys.channelThreads(conversationId), 'list');
        }
      }
    }
  }
  // Своё прочтение беседы письма гасит индикатор «Новое в чате» в журнале (#465).
  if (conversationId && own && cachedConversation(queryClient, conversationId)?.letter?.id) {
    batcher.push(lettersKeys.lists(), 'list');
  }
  // Своё прочтение беседы задачи мгновенно обновляет `💬 [+N]` в кэше, а счётчики/my_unread —
  // только при полном прочтении (`remaining === 0`) и без `force`, чтобы эхо своей вкладки не дублировало `POST /read` (#2028).
  if (own) {
    const taskId =
      typeof payload.taskId === 'string' && payload.taskId.length > 0
        ? payload.taskId
        : conversationId
          ? (cachedConversation(queryClient, conversationId)?.task?.id ?? '')
          : '';
    if (taskId) {
      const buckets = payload.unread as
        { urgent?: number; important?: number; normal?: number; quiet?: number } | undefined;
      const normalized = buckets
        ? {
            urgent: buckets.urgent ?? 0,
            important: buckets.important ?? 0,
            normal: buckets.normal ?? 0,
            quiet: buckets.quiet ?? 0,
          }
        : undefined;
      const remaining = normalized
        ? normalized.urgent + normalized.important + normalized.normal
        : 0;
      patchTaskUnreadInCache(
        queryClient,
        taskId,
        () => remaining,
        undefined,
        normalized ? { set: normalized } : undefined,
      );
      if (remaining === 0) {
        pushTaskUnreadInvalidations(queryClient, batcher);
      }
    }
  }
}
