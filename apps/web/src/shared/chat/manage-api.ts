import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ErrorCode, ui } from '@nodus/contracts';
import type { ConversationListItem, ConversationMember, Paginated } from '@nodus/contracts';
import { toast } from 'sonner';

import { ApiError, api } from '../api-client.js';
import { chatKeys } from './chat-keys.js';
import {
  forgetRemovedConversation,
  invalidateChatConversationMutation,
  invalidateConversationLists,
  invalidateProjectSpaceAll,
} from './conversation-list-invalidation.js';
import { favoriteKeys } from './favorites-api.js';
import { useVoicePlayerStore } from './voice/voice-player-store.js';
import { isProjectConversationsKey } from './conversation-rows.js';
import { updateConversationCaches } from './ws-apply-conversations.js';
import { uploadAvatar } from './avatar-upload.js';

/**
 * Хуки управления беседой (#186): переименование (changeInfo), аватар
 * (changeInfo), участники (addMembers/removeMembers/manageSettings — матрица
 * беседы). Живут в shared: потребители — топбар беседы, панель участников и
 * окно создания (features/chat), все хосты чата получают их одним кодом.
 */

/** Переименование — оптимистичное (I4): название в списке бесед меняется до
 *  ответа сервера, откат + тост при ошибке. */
export function useRenameConversation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, title }: { id: string; title: string }) =>
      api<ConversationListItem>(`/chat/conversations/${id}/info`, {
        method: 'PATCH',
        body: { title },
      }),
    onMutate: async ({ id, title }) => {
      await queryClient.cancelQueries({ queryKey: chatKeys.conversations() });
      const predicate = (q: { queryKey: readonly unknown[] }) =>
        q.queryKey[0] === 'chat' &&
        (q.queryKey[1] === 'conversations' || isProjectConversationsKey(q.queryKey));
      const snapshots = queryClient.getQueriesData({ predicate });
      updateConversationCaches(queryClient, id, (c) => ({ ...c, title }));
      return { snapshots };
    },
    onError: (_error, _vars, context) => {
      if (context?.snapshots) {
        for (const [key, data] of context.snapshots) {
          queryClient.setQueryData(key, data);
        }
      }
      toast.error(ui.common.saveError);
    },
    onSettled: (_data, _error, { id }) => {
      invalidateChatConversationMutation(queryClient, id);
    },
  });
}

/** Установка/смена аватара беседы: файл → multipart (квадратизация на
 *  сервере, sharp WebP) → свежий ConversationListItem; список инвалидируется.
 *  conversationId — переменная мутации (не проп хука): окно создания грузит
 *  аватар беседе, id которой узнаёт ТОЛЬКО после POST create — замыкание
 *  хука увидело бы пустой id (stale-closure, урок #87/gotchas). */
export function useSetConversationAvatar() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ conversationId, file }: { conversationId: string; file: File }) =>
      uploadAvatar<ConversationListItem>(
        { path: `/chat/conversations/${conversationId}/avatar`, domain: 'chat' },
        file,
      ),
    onSuccess: () => {
      toast.success(ui.common.avatarSaved);
    },
    onSettled: (_data, _error, vars) => {
      invalidateChatConversationMutation(queryClient, vars.conversationId);
    },
  });
}

/** Убрать аватар беседы (вернётся заглушка из инициалов). */
export function useRemoveConversationAvatar(conversationId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api<ConversationListItem>(`/chat/conversations/${conversationId}/avatar`, {
        method: 'DELETE',
      }),
    onSettled: () => {
      invalidateChatConversationMutation(queryClient, conversationId);
    },
  });
}

/** Участники беседы с ролями (#186): бесконечными страницами по 100 (потолок
 *  беседы 200 участников — чаще всего всё входит в первую). enabled — ленивые
 *  потребители (#176: автокомплит тянет состав при первом «@», не при монтировке). */
export function useConversationMembers(
  conversationId: string,
  search = '',
  {
    enabled = true,
    deactivatedOnly = false,
  }: { enabled?: boolean; deactivatedOnly?: boolean } = {},
) {
  return useInfiniteQuery({
    queryKey: [
      ...chatKeys.members(conversationId),
      deactivatedOnly ? 'deactivated' : 'active',
      search,
    ],
    initialPageParam: '',
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ limit: '100' });
      if (search) params.set('search', search);
      if (deactivatedOnly) params.set('deactivatedOnly', 'true');
      if (pageParam) params.set('cursor', pageParam);
      return api<Paginated<ConversationMember>>(
        `/chat/conversations/${conversationId}/members?${params}`,
      );
    },
    enabled: conversationId.length > 0 && enabled,
    getNextPageParam: (last) => last?.nextCursor ?? undefined,
  });
}

/** Добавление участников (право addMembers; сервер пропускает состоящих). */
export function useAddMembers(conversationId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (userIds: string[]) =>
      api<ConversationListItem>(`/chat/conversations/${conversationId}/members`, {
        method: 'POST',
        body: { userIds },
      }),
    onSuccess: () => {
      toast.success(ui.chat.membersAdded);
    },
    onError: (error) => {
      toast.error(
        error instanceof ApiError && error.code === ErrorCode.CHAT_MEMBERS_LIMIT_REACHED
          ? ui.chat.membersLimitReached
          : ui.common.saveError,
      );
    },
    onSettled: () => {
      invalidateChatConversationMutation(queryClient, conversationId);
      void queryClient.invalidateQueries({ queryKey: chatKeys.members(conversationId) });
    },
  });
}

/** Смена роли: модератор ⇄ участник (право manageSettings — владелец). */
export function useUpdateMemberRole(conversationId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: 'admin' | 'member' }) =>
      api<ConversationMember>(`/chat/conversations/${conversationId}/members/${userId}`, {
        method: 'PATCH',
        body: { role },
      }),
    onSettled: () => {
      invalidateChatConversationMutation(queryClient, conversationId);
      void queryClient.invalidateQueries({ queryKey: chatKeys.members(conversationId) });
    },
  });
}

/** Исключение участника (право removeMembers + иерархия ролей). */
export function useRemoveMember(conversationId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) =>
      api<void>(`/chat/conversations/${conversationId}/members/${userId}`, {
        method: 'DELETE',
      }),
    onSuccess: () => {
      toast.success(ui.chat.memberRemoved);
    },
    onSettled: () => {
      invalidateChatConversationMutation(queryClient, conversationId);
      void queryClient.invalidateQueries({ queryKey: chatKeys.members(conversationId) });
    },
  });
}

/**
 * Самостоятельный выход из группового чата или канала (#1687).
 * После ответа сервера останавливает голосовой плеер, синхронно убирает беседу
 * из локального кэша и обновляет списки и сводку непрочитанных.
 */
export function useLeaveConversation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id }: { id: string; isChannel?: boolean }) =>
      api<void>(`/chat/conversations/${id}/leave`, {
        method: 'POST',
      }),
    onSuccess: (_data, { id, isChannel }) => {
      useVoicePlayerStore.getState().stopIfConversation(id);
      const spaceIds = forgetRemovedConversation(queryClient, id);
      invalidateConversationLists(queryClient);
      for (const spaceId of spaceIds) invalidateProjectSpaceAll(queryClient, spaceId);
      toast.success(isChannel ? ui.chat.leaveChannelSuccess : ui.chat.leaveChatSuccess);
    },
    onError: () => {
      toast.error(ui.common.saveError);
    },
  });
}

/**
 * Полное удаление беседы владельцем или администратором портала (#1688, #1876).
 * После ответа сервера чистит кэш беседы (без пересоздания `direct`), точечно
 * обновляет списки, затронутые пространства и «Избранное».
 */
export function useDeleteConversation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id }: { id: string; isChannel?: boolean }) =>
      api<void>(`/chat/conversations/${id}`, {
        method: 'DELETE',
      }),
    onSuccess: (_data, { id, isChannel }) => {
      useVoicePlayerStore.getState().stopIfConversation(id);
      const spaceIds = forgetRemovedConversation(queryClient, id);
      invalidateConversationLists(queryClient);
      for (const spaceId of spaceIds) invalidateProjectSpaceAll(queryClient, spaceId);
      void queryClient.invalidateQueries({ queryKey: favoriteKeys.all });
      toast.success(isChannel ? ui.chat.adminDeleteChannelSuccess : ui.chat.adminDeleteSuccess);
    },
    onError: () => {
      toast.error(ui.common.saveError);
    },
  });
}
