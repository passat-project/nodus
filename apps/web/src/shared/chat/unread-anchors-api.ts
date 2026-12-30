import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type {
  ConversationListItem,
  ConversationUnreadAnchors,
  ReadMentionsBody,
  ReadMentionsResult,
  ReadReactionsBody,
  ReadReactionsResult,
} from '@nodus/contracts';

import { api } from '../api-client.js';
import { invalidateNow } from '../api/task-invalidate.js';
import { chatKeys } from './chat-keys.js';
import { cachedConversation } from './chat-queries.js';
import { updateConversationCaches } from './ws-apply-conversations.js';

/** Обновляет счётчики `unreadReactionsCount` / `unreadMentionsCount` беседы во всех кэшах:
 *  общий список, scoped-вкладки, списки задач/писем Пространства проекта и одиночные строки (#1845). */
export function patchConversationUnreadAnchorsCount(
  queryClient: QueryClient,
  conversationId: string,
  patch: { unreadReactionsCount?: number; unreadMentionsCount?: number },
): void {
  updateConversationCaches(queryClient, conversationId, (item: ConversationListItem) => {
    const nextReactions =
      patch.unreadReactionsCount !== undefined
        ? patch.unreadReactionsCount
        : item.unreadReactionsCount;
    const nextMentions =
      patch.unreadMentionsCount !== undefined
        ? patch.unreadMentionsCount
        : item.unreadMentionsCount;
    if (nextReactions === item.unreadReactionsCount && nextMentions === item.unreadMentionsCount) {
      return item;
    }
    return {
      ...item,
      ...(nextReactions !== undefined ? { unreadReactionsCount: nextReactions } : {}),
      ...(nextMentions !== undefined ? { unreadMentionsCount: nextMentions } : {}),
    };
  });
}

/** Загружает хронологическую очередь непрочитанных упоминаний и непросмотренных реакций беседы (#1845). */
export function useUnreadAnchors(conversationId: string | null | undefined, enabled = true) {
  return useQuery<ConversationUnreadAnchors>({
    queryKey: chatKeys.unreadAnchors(conversationId ?? ''),
    queryFn: () =>
      api<ConversationUnreadAnchors>(`/chat/conversations/${conversationId}/unread-anchors`),
    enabled: Boolean(conversationId) && enabled,
    staleTime: 10_000,
    refetchOnWindowFocus: false,
  });
}

/** Оптимистично гасит непросмотренные реакции на сообщениях (или во всей беседе/треде, I4). */
export function useMarkReactionsRead(conversationId: string) {
  const queryClient = useQueryClient();
  const mutationKey = ['chat', 'mark-reactions-read', conversationId] as const;
  return useMutation<
    ReadReactionsResult,
    Error,
    ReadReactionsBody,
    { prevAnchors?: ConversationUnreadAnchors; prevReactionsCount?: number }
  >({
    mutationKey,
    mutationFn: (body) =>
      api<ReadReactionsResult>(`/chat/conversations/${conversationId}/reactions/read`, {
        method: 'POST',
        body,
      }),
    onMutate: async (body) => {
      const key = chatKeys.unreadAnchors(conversationId);
      await queryClient.cancelQueries({ queryKey: key, exact: true });
      const prevAnchors = queryClient.getQueryData<ConversationUnreadAnchors>(key);
      const prevReactionsCount = cachedConversation(
        queryClient,
        conversationId,
      )?.unreadReactionsCount;
      if (prevAnchors) {
        const removeIds = new Set(body.messageIds ?? []);
        const nextReactions = body.all
          ? body.threadRootId
            ? prevAnchors.reactions.filter((r) => r.threadRootId !== body.threadRootId)
            : []
          : prevAnchors.reactions.filter((r) => !removeIds.has(r.messageId));
        const nextCount = nextReactions.reduce((sum, item) => sum + item.count, 0);
        queryClient.setQueryData<ConversationUnreadAnchors>(key, {
          ...prevAnchors,
          reactions: nextReactions,
          unreadReactionsCount: nextCount,
        });
        patchConversationUnreadAnchorsCount(queryClient, conversationId, {
          unreadReactionsCount: nextCount,
        });
      } else if (body.all && !body.threadRootId) {
        patchConversationUnreadAnchorsCount(queryClient, conversationId, {
          unreadReactionsCount: 0,
        });
      }
      return { prevAnchors, prevReactionsCount };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prevAnchors) {
        queryClient.setQueryData(chatKeys.unreadAnchors(conversationId), ctx.prevAnchors);
      }
      const restoreCount = ctx?.prevAnchors?.unreadReactionsCount ?? ctx?.prevReactionsCount;
      if (restoreCount !== undefined) {
        patchConversationUnreadAnchorsCount(queryClient, conversationId, {
          unreadReactionsCount: restoreCount,
        });
      }
    },
    onSuccess: (result, vars) => {
      // При двух быстрых кликах подряд не перетираем оптимистичное состояние второго
      // промежуточным ответом первого; финальная мутация синхронизирует серверный остаток.
      if (queryClient.isMutating({ mutationKey }) > 1) return;
      patchConversationUnreadAnchorsCount(queryClient, conversationId, {
        unreadReactionsCount: result.unreadReactionsCount,
      });
      void invalidateNow(queryClient, chatKeys.unreadAnchors(conversationId));
      if (vars.all || vars.threadRootId) {
        void invalidateNow(queryClient, chatKeys.threadStates(conversationId));
      }
    },
  });
}

/** Оптимистично сбрасывает непрочитанные упоминания в беседе или треде по ПКМ на `@` (#1845). */
export function useMarkMentionsRead(conversationId: string) {
  const queryClient = useQueryClient();
  const mutationKey = ['chat', 'mark-mentions-read', conversationId] as const;
  return useMutation<
    ReadMentionsResult,
    Error,
    ReadMentionsBody,
    { prevAnchors?: ConversationUnreadAnchors; prevMentionsCount?: number }
  >({
    mutationKey,
    mutationFn: (body) =>
      api<ReadMentionsResult>(`/chat/conversations/${conversationId}/mentions/read`, {
        method: 'POST',
        body,
      }),
    onMutate: async (body) => {
      const key = chatKeys.unreadAnchors(conversationId);
      await queryClient.cancelQueries({ queryKey: key, exact: true });
      const prevAnchors = queryClient.getQueryData<ConversationUnreadAnchors>(key);
      const prevMentionsCount = cachedConversation(
        queryClient,
        conversationId,
      )?.unreadMentionsCount;
      if (prevAnchors) {
        const nextMentions = body.threadRootId
          ? prevAnchors.mentions.filter((m) => m.threadRootId !== body.threadRootId)
          : [];
        queryClient.setQueryData<ConversationUnreadAnchors>(key, {
          ...prevAnchors,
          mentions: nextMentions,
          unreadMentionsCount: nextMentions.length,
        });
        patchConversationUnreadAnchorsCount(queryClient, conversationId, {
          unreadMentionsCount: nextMentions.length,
        });
      } else if (!body.threadRootId) {
        patchConversationUnreadAnchorsCount(queryClient, conversationId, {
          unreadMentionsCount: 0,
        });
      }
      return { prevAnchors, prevMentionsCount };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prevAnchors) {
        queryClient.setQueryData(chatKeys.unreadAnchors(conversationId), ctx.prevAnchors);
      }
      const restoreCount = ctx?.prevAnchors?.unreadMentionsCount ?? ctx?.prevMentionsCount;
      if (restoreCount !== undefined) {
        patchConversationUnreadAnchorsCount(queryClient, conversationId, {
          unreadMentionsCount: restoreCount,
        });
      }
    },
    onSuccess: (result) => {
      if (queryClient.isMutating({ mutationKey }) > 1) return;
      patchConversationUnreadAnchorsCount(queryClient, conversationId, {
        unreadMentionsCount: result.unreadMentionsCount,
      });
      void invalidateNow(queryClient, chatKeys.unreadAnchors(conversationId));
    },
  });
}
