/* eslint-disable nodus-internal/max-lines-warn -- запросы и мутации проектного пространства и вступления в тихие чаты (#456, #1961) */
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import type {
  ConversationListItem,
  FollowConversationBody,
  FollowConversationResult,
  Paginated,
  PatchProjectMessengerBody,
  PatchProjectMessengerResult,
  ProjectFeedCard,
  ProjectMessengerItem,
  ProjectNodeConversationResult,
  ProjectNodesSummary,
  ProjectSpaceSummary,
  SendMessageBody,
  SendProjectNodeMessageResult,
} from '@nodus/contracts';

import { api, ApiError } from '../api-client.js';
import { isDomainMocked } from '../api/api-mock-config.js';
import { useModuleEnabled } from '../api/module-available.js';
import { tasksKeys } from '../api/tasks-keys.js';
import { rejoinConversation } from '../socket/socket-client.js';
import { useSocketStatusStore } from '../socket/socket-status-store.js';
import { chatKeys } from './chat-keys.js';
import { invalidateConversationLists } from './conversation-list-invalidation.js';
import { fetchSafeConversationPage, mergeStaleConversationItem } from './ws-apply-conversations.js';

/** Интервал fallback-опроса пространства проекта (в мок-режиме поллинг выключен). */
function spacePoll(connected: boolean): number | false {
  if (isDomainMocked('chat')) return false;
  return connected ? 60_000 : 25_000;
}

/** Загружает одиночную беседу с защитой от отката `lastMessage`/`readAt` (#1880); при 404 возвращает `null`. */
async function fetchConversationOrNull(
  queryClient: ReturnType<typeof useQueryClient>,
  queryKey: readonly unknown[],
  url: string,
): Promise<ConversationListItem | null> {
  try {
    return mergeStaleConversationItem(queryClient, queryKey, await api<ConversationListItem>(url));
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

/** Общий чат проекта (`project_chat`, Срез 1 под #685 и вкладка «Общий чат» #456). */
export function useProjectChatConversation(projectId: string, enabled = true) {
  const queryClient = useQueryClient();
  const chatEnabled = useModuleEnabled('chat', 'chat');
  const socketConnected = useSocketStatusStore((s) => s.connected);
  const key = chatKeys.byProjectChat(projectId);
  return useQuery({
    queryKey: key,
    queryFn: () =>
      fetchConversationOrNull(queryClient, key, `/chat/conversations/by-project/${projectId}/chat`),
    enabled: chatEnabled && enabled && projectId.length > 0,
    refetchInterval: spacePoll(socketConnected),
    refetchIntervalInBackground: false,
  });
}

/** Одиночная беседа по id (для панели `ОБСУЖДЕНИЕ` в «Ленте», вкл. `readOnly`). */
export function useConversationById(id: string | null, enabled = true) {
  const queryClient = useQueryClient();
  const chatEnabled = useModuleEnabled('chat', 'chat');
  const key = chatKeys.conversation(id ?? '');
  return useQuery({
    queryKey: key,
    queryFn: () => fetchConversationOrNull(queryClient, key, `/chat/conversations/${id}`),
    enabled: chatEnabled && enabled && Boolean(id),
  });
}

/** Список проектов-участий и «Без проекта» во вкладке «Проекты» мессенджера (`GET /chat/projects`). */
export function useMessengerProjects(
  search?: string,
  includeClosed = false,
  enabled = true,
  unreadOnly = false,
) {
  const chatEnabled = useModuleEnabled('chat', 'chat');
  const socketConnected = useSocketStatusStore((s) => s.connected);
  const query = search?.trim() ?? '';
  return useInfiniteQuery({
    queryKey: chatKeys.projects(query || undefined, includeClosed, unreadOnly),
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams();
      if (query) params.set('search', query);
      if (includeClosed) params.set('includeClosed', 'true');
      if (unreadOnly) params.set('unreadOnly', 'true');
      if (pageParam) params.set('cursor', pageParam);
      const qs = params.toString();
      return api<Paginated<ProjectMessengerItem>>(`/chat/projects${qs ? `?${qs}` : ''}`);
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled: chatEnabled && enabled,
    refetchInterval: spacePoll(socketConnected),
    refetchIntervalInBackground: false,
    placeholderData: keepPreviousData,
    ...(unreadOnly ? { staleTime: 0 } : {}),
  });
}

/** Сводка непрочитанных вкладок «Задачи»/«Письма», числа участников и `pinned`/`muted` (#1510). */
export function useProjectSpaceSummary(projectId: string, enabled = true) {
  const chatEnabled = useModuleEnabled('chat', 'chat');
  const socketConnected = useSocketStatusStore((s) => s.connected);
  return useQuery({
    queryKey: chatKeys.projectSpaceSummary(projectId),
    queryFn: () => api<ProjectSpaceSummary>(`/chat/projects/${projectId}/space-summary`),
    enabled: chatEnabled && enabled && projectId.length > 0,
    refetchInterval: spacePoll(socketConnected),
    refetchIntervalInBackground: false,
  });
}

/** Список задач или писем внутри проекта либо «Без проекта» (`GET /chat/projects/:id/conversations`, #1510). */
export function useProjectSpaceConversations(
  projectId: string,
  kind: 'task' | 'letter',
  opts: { search?: string; includeClosed?: boolean; unreadOnly?: boolean; enabled?: boolean } = {},
) {
  const queryClient = useQueryClient();
  const chatEnabled = useModuleEnabled('chat', 'chat');
  const socketConnected = useSocketStatusStore((s) => s.connected);
  const query = opts.search?.trim() ?? '';
  const includeClosed = opts.includeClosed ?? false;
  const unreadOnly = opts.unreadOnly ?? false;
  const key = chatKeys.projectConversations(
    projectId,
    kind,
    query || undefined,
    includeClosed,
    unreadOnly,
  );
  return useInfiniteQuery({
    queryKey: key,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ kind });
      if (query) params.set('search', query);
      if (includeClosed) params.set('includeClosed', 'true');
      if (unreadOnly) params.set('unreadOnly', 'true');
      if (pageParam) params.set('cursor', pageParam);
      return fetchSafeConversationPage(
        queryClient,
        key,
        `/chat/projects/${projectId}/conversations?${params.toString()}`,
      );
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled: chatEnabled && (opts.enabled ?? true) && projectId.length > 0,
    refetchInterval: spacePoll(socketConnected),
    refetchIntervalInBackground: false,
    placeholderData: keepPreviousData,
    ...(unreadOnly ? { staleTime: 0 } : {}),
  });
}

/** Общая «Лента» проекта (`ASC`, свежее внизу, догрузка вверх по курсору). */
export function useProjectFeed(projectId: string, enabled = true) {
  const chatEnabled = useModuleEnabled('chat', 'chat');
  const socketConnected = useSocketStatusStore((s) => s.connected);
  return useInfiniteQuery({
    queryKey: chatKeys.projectFeed(projectId),
    queryFn: ({ pageParam }) => {
      const qs = pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : '';
      return api<Paginated<ProjectFeedCard>>(`/chat/projects/${projectId}/feed${qs}`);
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled: chatEnabled && enabled && projectId.length > 0,
    refetchInterval: spacePoll(socketConnected),
    refetchIntervalInBackground: false,
  });
}

/** Сводка живых папок проекта (`GET /chat/projects/:projectId/nodes-summary`). */
export function useProjectNodesSummary(projectId: string, enabled = true) {
  const chatEnabled = useModuleEnabled('chat', 'chat');
  const socketConnected = useSocketStatusStore((s) => s.connected);
  return useQuery({
    queryKey: chatKeys.projectNodesSummary(projectId),
    queryFn: () => api<ProjectNodesSummary>(`/chat/projects/${projectId}/nodes-summary`),
    enabled: chatEnabled && enabled && projectId.length > 0,
    refetchInterval: spacePoll(socketConnected),
    refetchIntervalInBackground: false,
  });
}

/** Ленивое чтение беседы папки (`{ conversation: null, node }` если сообщений ещё не было). */
export function useProjectNodeConversation(
  projectId: string,
  nodeId: string | null,
  enabled = true,
) {
  const qc = useQueryClient();
  const chatEnabled = useModuleEnabled('chat', 'chat');
  const key = chatKeys.byProjectNode(projectId, nodeId ?? '');
  return useQuery({
    queryKey: key,
    queryFn: async () => {
      const res = await api<ProjectNodeConversationResult>(
        `/chat/conversations/by-project/${projectId}/nodes/${nodeId}`,
      );
      if (!res.conversation) return res;
      return { ...res, conversation: mergeStaleConversationItem(qc, key, res.conversation) };
    },
    enabled: chatEnabled && enabled && projectId.length > 0 && Boolean(nodeId),
  });
}

/** Ленивое создание `project_node` при отправке первого сообщения в пустую папку. */
export function useSendFirstNodeMessage(projectId: string, nodeId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: SendMessageBody) =>
      api<SendProjectNodeMessageResult>(
        `/chat/conversations/by-project/${projectId}/nodes/${nodeId}/messages`,
        {
          method: 'POST',
          body,
        },
      ),
    onSuccess: (result) => {
      queryClient.setQueryData<ProjectNodeConversationResult>(
        chatKeys.byProjectNode(projectId, nodeId),
        (old) => ({
          conversation: result.conversation,
          node: old?.node ?? result.conversation.node!,
        }),
      );
      void queryClient.invalidateQueries({ queryKey: chatKeys.projectNodesSummary(projectId) });
      void queryClient.invalidateQueries({ queryKey: chatKeys.projectFeed(projectId) });
      void queryClient.invalidateQueries({ queryKey: chatKeys.projectsLists() });
      invalidateConversationLists(queryClient);
    },
  });
}

/** Переключение подписки «Следить» на папку проекта (`POST /chat/conversations/:id/follow`). */
export function useFollowConversation(projectId?: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      conversationId,
      following,
    }: { conversationId: string } & FollowConversationBody) =>
      api<FollowConversationResult>(`/chat/conversations/${conversationId}/follow`, {
        method: 'POST',
        body: { following },
      }),
    onSuccess: (_data, vars) => {
      void queryClient.invalidateQueries({ queryKey: chatKeys.conversation(vars.conversationId) });
      if (projectId) {
        void queryClient.invalidateQueries({ queryKey: chatKeys.projectNodesSummary(projectId) });
        void queryClient.invalidateQueries({ queryKey: chatKeys.projectFeed(projectId) });
        void queryClient.invalidateQueries({
          queryKey: [...chatKeys.conversations(), 'project-node', projectId],
        });
      }
      void queryClient.invalidateQueries({ queryKey: chatKeys.projectsLists() });
      invalidateConversationLists(queryClient);
    },
  });
}

/** Присоединение к чужому `readOnly` обсуждению задачи/письма из «Ленты» (`POST /join`). */
export function useJoinConversation(projectId?: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (conversationId: string) =>
      api<ConversationListItem>(`/chat/conversations/${conversationId}/join`, {
        method: 'POST',
      }),
    onSuccess: (conversation) => {
      queryClient.setQueryData(chatKeys.conversation(conversation.id), conversation);
      queryClient.setQueryData(chatKeys.conversationLookup(conversation.id), conversation);
      // Синхронно обновляем одиночные ключи карточки (`byTask`/`byLetter`) и
      // инвалидируем деталь задачи, чтобы тихий режим, подсказка и блок «Наблюдатели»
      // обновились сразу без ожидания WS или F5 (#1961).
      if (conversation.task?.id) {
        queryClient.setQueryData(chatKeys.byTask(conversation.task.id), conversation);
        void queryClient.invalidateQueries({ queryKey: tasksKeys.detail(conversation.task.id) });
      }
      if (conversation.letter?.id) {
        queryClient.setQueryData(chatKeys.byLetter(conversation.letter.id), conversation);
      }
      // После вступления в обсуждение повторно подписываемся на WS-комнату беседы,
      // если предыдущая попытка join отклонилась до подтверждения членства.
      rejoinConversation(conversation.id);
      if (projectId) {
        void queryClient.invalidateQueries({ queryKey: chatKeys.projectFeed(projectId) });
        void queryClient.invalidateQueries({ queryKey: chatKeys.projectSpaceSummary(projectId) });
        void queryClient.invalidateQueries({
          queryKey: chatKeys.projectConversationsPrefix(projectId),
        });
      }
      void queryClient.invalidateQueries({ queryKey: chatKeys.projectsLists() });
      invalidateConversationLists(queryClient);
    },
  });
}

/** Закрепить / заглушить проект в списке вкладки «Проекты» (`PATCH /chat/projects/:projectId`). */
export function usePatchMessengerProject() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ projectId, body }: { projectId: string; body: PatchProjectMessengerBody }) =>
      api<PatchProjectMessengerResult>(`/chat/projects/${projectId}`, {
        method: 'PATCH',
        body,
      }),
    onSuccess: (_data, vars) => {
      void queryClient.invalidateQueries({ queryKey: chatKeys.projectsLists() });
      void queryClient.invalidateQueries({ queryKey: chatKeys.projectFeed(vars.projectId) });
      void queryClient.invalidateQueries({
        queryKey: chatKeys.projectSpaceSummary(vars.projectId),
      });
      void queryClient.invalidateQueries({
        queryKey: chatKeys.projectConversationsPrefix(vars.projectId),
      });
      void queryClient.invalidateQueries({
        queryKey: chatKeys.projectNodesSummary(vars.projectId),
      });
      void queryClient.invalidateQueries({ queryKey: chatKeys.byProject(vars.projectId) });
      void queryClient.invalidateQueries({ queryKey: chatKeys.byProjectChat(vars.projectId) });
      void queryClient.invalidateQueries({
        queryKey: [...chatKeys.conversations(), 'project-node', vars.projectId],
      });
      invalidateConversationLists(queryClient);
    },
  });
}
