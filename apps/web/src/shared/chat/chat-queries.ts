import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import type {
  ChatMessage,
  ChatUnreadSummary,
  ConversationListItem,
  Paginated,
  ThreadStateList,
  UrgentPolicy,
} from '@nodus/contracts';

import { api, ApiError } from '../api-client.js';
import { isDomainMocked } from '../api/api-mock-config.js';
import { useModuleEnabled } from '../api/module-available.js';
import { useAuthStore } from '../auth-store.js';
import { useSocketStatusStore } from '../socket/socket-status-store.js';
import { chatKeys, type ConversationScope } from './chat-keys.js';
import { cachedConversation } from './conversation-rows.js';
import { filterPendingDeletedPage } from './deleted-messages-state.js';
import { confirmedIds, mergeHistoryPage, type HistoryPage } from './feed-merge.js';
import { fetchSafeConversationPage, mergeStaleConversationItem } from './ws-apply-conversations.js';
import { reapplyRecentReadsSince } from './ws-apply-read-by.js';

/** Запросы чата (чтение): ленты, треды, списки бесед, состояния трэдов,
 *  политика важных; ключи — единая фабрика chat-keys.ts. */

/** Политика дневного лимита важных (#177): remaining/limit/resetAt/groupMax.
 *  Тянется при монтировании композера (молния обязана знать приглушение до
 *  первого клика — ревизия модели 05.10); staleTime 30 с схлопывает соседние
 *  беседы, за сутки лимит меняется только отправками самого пользователя. */
export function useUrgentPolicy(enabled: boolean) {
  return useQuery({
    queryKey: chatKeys.urgentPolicy(),
    queryFn: () => api<UrgentPolicy>('/chat/urgent/policy'),
    enabled,
    staleTime: 30_000,
  });
}

/** Императивный догруз политики (guardrail перед отправкой requireAck:
 *  кэш общий с useUrgentPolicy — если счётчик уже открыт, запроса нет). */
export function fetchUrgentPolicy(queryClient: ReturnType<typeof useQueryClient>) {
  return queryClient.fetchQuery({
    queryKey: chatKeys.urgentPolicy(),
    queryFn: () => api<UrgentPolicy>('/chat/urgent/policy'),
    staleTime: 30_000,
  });
}

/** Живой чат: до WS-шлюза (#48) ленты опрашивались часто (5/10 с); с #104
 *  основной путь — WS-события → инвалидации, опрос остаётся fallback:
 *  редкий при живом сокете (60 с), частый — без него (разрыв). В мок-режиме
 *  поллинг не нужен — данные статичны; фоновые табы не опрашиваются. */
const LIVE_CHAT_POLL = { conversations: 25_000, messages: 15_000 } as const;
const SOCKET_POLL_FALLBACK_MS = 60_000;

function livePoll(intervalMs: number, socketConnected: boolean): number | false {
  if (isDomainMocked('chat')) return false;
  return socketConnected ? SOCKET_POLL_FALLBACK_MS : intervalMs;
}

export function useConversationMessages(id: string) {
  const queryClient = useQueryClient();
  const socketConnected = useSocketStatusStore((s) => s.connected);
  return useQuery({
    queryKey: chatKeys.messages(id),
    // Первое окно limit=100 — максимум контракта; история старее окна
    // догружается по 50 при прокрутке вверх (#307, messages-history.ts).
    queryFn: async () => {
      const startedAt = Date.now();
      const knownBefore = confirmedIds(
        queryClient.getQueryData<HistoryPage>(chatKeys.messages(id)),
      );
      const page = filterPendingDeletedPage(
        await api<Paginated<ChatMessage>>(`/chat/conversations/${id}/messages?limit=100`),
      );
      // Рефеч не съедает летящие отправки (#243) и догруженную историю
      // (#307): свежее окно — истина своего диапазона, старше — живёт в кэше.
      const merged = mergeHistoryPage(
        queryClient.getQueryData<HistoryPage>(chatKeys.messages(id)),
        page,
        knownBefore,
      );
      // #1880: не откатываем локальные WS-квитанции (`readBy`/`readAt`),
      // прилетевшие за время полёта `GET /messages`.
      const meId = useAuthStore.getState().user?.id ?? null;
      const isDirect = cachedConversation(queryClient, id)?.type === 'direct';
      const items = reapplyRecentReadsSince(
        queryClient,
        id,
        merged.items,
        startedAt,
        meId,
        isDirect,
      );
      return items === merged.items ? merged : { ...merged, items };
    },
    enabled: id.length > 0,
    // Возврат в беседу после `conv:leave` (#1880, как у тредов #303): всегда
    // фоново сверяем ленту с сервером, чтобы подтянуть пропущенные за время
    // отсутствия в `conv:{id}` квитанции «Просмотрено», реакции, опросы и закрепы.
    refetchOnMount: 'always',
    refetchInterval: livePoll(LIVE_CHAT_POLL.messages, socketConnected),
    refetchIntervalInBackground: false,
  });
}

/** Список бесед мессенджера (переехал в shared, #87: диалог пересылки —
 *  shared-слой; features/chat/api/chat-api.ts реэкспортирует). */
export function useConversations() {
  const qc = useQueryClient();
  const socketConnected = useSocketStatusStore((s) => s.connected);
  const key = chatKeys.conversations();
  return useQuery({
    queryKey: key,
    queryFn: () => fetchSafeConversationPage(qc, key, '/chat/conversations'),
    enabled: useModuleEnabled('chat', 'chat'),
    refetchInterval: livePoll(LIVE_CHAT_POLL.conversations, socketConnected),
    refetchIntervalInBackground: false,
  });
}

/** Сводка непрочитанных по вкладкам «Чаты» / «Чаты задач и писем» (#409):
 *  точная сумма по всем беседам — список пагинирован, сумма первой страницы
 *  врёт. Опрос и WS-инвалидации — те же, что у списка (ключ под его префиксом). */
export function useChatUnreadSummary() {
  const socketConnected = useSocketStatusStore((s) => s.connected);
  const chatEnabled = useModuleEnabled('chat', 'chat');
  return useQuery({
    queryKey: chatKeys.unreadSummary(),
    queryFn: () => api<ChatUnreadSummary>('/chat/conversations/unread-summary'),
    enabled: chatEnabled,
    refetchInterval: livePoll(LIVE_CHAT_POLL.conversations, socketConnected),
    refetchIntervalInBackground: false,
  });
}

/** Вкладка мессенджера (#252): «Чаты» (люди и каналы) или «Чаты задач и
 *  писем» — серверный фильтр типа и курсорная подгрузка по 50 (чаты задач
 *  не вытесняют людей из первой страницы общего списка). Серверный поиск
 *  (#956): `search` ищет по названию беседы, участникам и названию/номеру
 *  задачи/письма (порты владельцев) — не только по загруженным 50 строкам. */
export function useScopedConversations(
  scope: ConversationScope,
  search?: string,
  includeClosed = false,
  unreadOnly = false,
) {
  const qc = useQueryClient();
  const socketConnected = useSocketStatusStore((s) => s.connected);
  const query = search?.trim() ?? '';
  const key = chatKeys.scoped(scope, query || undefined, includeClosed, unreadOnly);
  return useInfiniteQuery({
    queryKey: key,
    queryFn: ({ pageParam }) => {
      const q = query ? `&search=${encodeURIComponent(query)}&limit=100` : '';
      const closed = includeClosed ? '&includeClosed=true' : '';
      const unread = unreadOnly ? '&unreadOnly=true' : '';
      const cursor = pageParam ? `&cursor=${pageParam}` : '';
      return fetchSafeConversationPage(
        qc,
        key,
        `/chat/conversations?scope=${scope}${q}${closed}${unread}${cursor}`,
      );
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled: useModuleEnabled('chat', 'chat'),
    refetchInterval: livePoll(LIVE_CHAT_POLL.conversations, socketConnected),
    refetchIntervalInBackground: false,
    placeholderData: keepPreviousData,
    ...(unreadOnly ? { staleTime: 0 } : {}),
  });
}

/**
 * Поиск бесед для пикеров (#956) — «Переслать»: серверный поиск по названию,
 * участникам и названию сущности (задачи/письма). Один запрос до 100 строк:
 * пикер не листает курсор, но ищет по ВСЕМ беседам, а не по первым 50.
 */
export function useConversationSearch(search: string) {
  const chatEnabled = useModuleEnabled('chat', 'chat');
  const query = search.trim();
  return useQuery({
    queryKey: chatKeys.search(query),
    queryFn: () =>
      api<Paginated<ConversationListItem>>(
        `/chat/conversations?search=${encodeURIComponent(query)}&limit=100`,
      ),
    enabled: chatEnabled && query.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
}

export {
  useActiveConversation,
  useConversationById,
  useConversationLookup,
} from './chat-lookup-queries.js';

/** Чат задачи (#252) — обычная беседа мессенджера: find-or-create на
 *  стороне API (не участник задачи — 404), карточка рисует ConversationPane. */
export function useTaskConversation(taskId: string) {
  const queryClient = useQueryClient();
  const key = chatKeys.byTask(taskId);
  return useQuery({
    queryKey: key,
    queryFn: async () =>
      mergeStaleConversationItem(
        queryClient,
        key,
        await api<ConversationListItem>(`/chat/conversations/by-task/${taskId}`),
      ),
    enabled: taskId.length > 0 && !taskId.startsWith('temp-'),
    retry: false,
  });
}

/** Чат письма (#55, Р10): find-or-create беседы по письму на стороне API;
 *  не участнику — 404, поэтому хост включает запрос только участнику
 *  (`access.isParticipant`), остальным — «Присоединиться к обсуждению». */
export function useLetterConversation(letterId: string, enabled: boolean) {
  const queryClient = useQueryClient();
  const key = chatKeys.byLetter(letterId);
  return useQuery({
    queryKey: key,
    queryFn: async () =>
      mergeStaleConversationItem(
        queryClient,
        key,
        await api<ConversationListItem>(`/chat/conversations/by-letter/${letterId}`),
      ),
    enabled: enabled && letterId.length > 0,
    retry: false,
  });
}

/** Канал проекта (#52, Р8): find-or-create беседы `project_channel` на
 *  стороне API; не участнику проекта — 404, поэтому запрос включается только
 *  участнику (`project.myMembership`), остальным — «Присоединитесь». */
export function useProjectConversation(projectId: string, enabled: boolean) {
  const queryClient = useQueryClient();
  const key = chatKeys.byProject(projectId);
  return useQuery({
    queryKey: key,
    queryFn: async () =>
      mergeStaleConversationItem(
        queryClient,
        key,
        await api<ConversationListItem>(`/chat/conversations/by-project/${projectId}`),
      ),
    enabled: enabled && projectId.length > 0,
    retry: false,
  });
}

/** Тред канала: корневое сообщение + ответы (ровно один уровень). */
export function useThreadMessages(conversationId: string, threadRootId: string) {
  const queryClient = useQueryClient();
  const socketConnected = useSocketStatusStore((s) => s.connected);
  return useQuery({
    queryKey: chatKeys.thread(conversationId, threadRootId),
    queryFn: async () => {
      const startedAt = Date.now();
      const knownBefore = confirmedIds(
        queryClient.getQueryData<HistoryPage>(chatKeys.thread(conversationId, threadRootId)),
      );
      const page = filterPendingDeletedPage(
        await api<Paginated<ChatMessage>>(
          `/chat/conversations/${conversationId}/messages?threadRootId=${threadRootId}&limit=100`,
        ),
      );
      // Как и лента: летящие ответы и догруженная история переживают рефеч
      // (#243/#307). Граница истории в треде — самый старый ОТВЕТ снимка,
      // а не корень: корень по seq старше ответов (#1089).
      const merged = mergeHistoryPage(
        queryClient.getQueryData<HistoryPage>(chatKeys.thread(conversationId, threadRootId)),
        page,
        knownBefore,
        { threadRootId },
      );
      const meId = useAuthStore.getState().user?.id ?? null;
      const isDirect = cachedConversation(queryClient, conversationId)?.type === 'direct';
      const items = reapplyRecentReadsSince(
        queryClient,
        conversationId,
        merged.items,
        startedAt,
        meId,
        isDirect,
      );
      return items === merged.items ? merged : { ...merged, items };
    },
    enabled: conversationId.length > 0 && threadRootId.length > 0,
    // Открытие окна трэда = момент интереса: ВСЕГДА сверяемся с сервером,
    // даже когда кэш моложе staleTime (#303). Если WS-событие о ответе не
    // дошло (разрыв сокета, гонка conv:join при открытии беседы), кэш окна
    // никто не пометит протухшим — до фикса повторное открытие в течение
    // 30 с показывало старый снимок («зашёл — сообщения нет, F5 — есть»).
    // Кэш рисуется мгновенно, сверка идёт фоном — без мигания.
    refetchOnMount: 'always',
    refetchInterval: livePoll(LIVE_CHAT_POLL.messages, socketConnected),
    refetchIntervalInBackground: false,
  });
}

/** Состояния трэдов для текущего пользователя (раунд 3): карта rootId →
 *  { watched, unreadCount } — точка «есть новые» на счётчике ответов поста
 *  и состояние кнопки «Следить» в шапке окна треда. Тот же fetch — гейт
 *  всплытия уведомлений о трэдах (thread-notify-gate, #300). */
export function fetchThreadStates(conversationId: string): Promise<ThreadStateList> {
  return api<ThreadStateList>(`/chat/conversations/${conversationId}/threads/state`);
}

/** Стабильный селектор `ThreadStateList → Map` на уровне модуля: inline-функция
 *  в `useQuery({ select })` в TanStack Query v5 пересоздаёт `Map` на каждом рендере
 *  (т.к. `replaceEqualDeep` не сравнивает `Map`), что вызывало цикл ререндеров в `ChannelFeed`. */
function selectThreadStatesMap(data: ThreadStateList) {
  return new Map(data.items.map((s) => [s.threadRootId, s]));
}

export function useThreadStates(conversationId: string) {
  const socketConnected = useSocketStatusStore((s) => s.connected);
  return useQuery({
    queryKey: chatKeys.threadStates(conversationId),
    queryFn: () => fetchThreadStates(conversationId),
    select: selectThreadStatesMap,
    enabled: conversationId.length > 0,
    refetchOnMount: 'always',
    refetchInterval: livePoll(LIVE_CHAT_POLL.conversations, socketConnected),
    refetchIntervalInBackground: false,
  });
}

export { cachedConversation };

/** Личный диалог с сотрудником (карточка сотрудника — чат всегда справа):
 *  find-or-create на стороне API (POST — у вызова есть побочный эффект,
 *  #343), клиент читает как query: повтор идемпотентен.
 *
 *  `enabled: false` — карточка сотрудника открыта на другой вкладке (#972):
 *  открытие профиля не создаёт диалог молча, find-or-create уходит только
 *  при первом показе вкладки «Чат». */
export function useDirectConversation(userId: string, options: { enabled?: boolean } = {}) {
  const queryClient = useQueryClient();
  const queryKey = chatKeys.direct(userId);
  const removed = queryClient.getQueryData(queryKey) === null;
  return useQuery<ConversationListItem | null>({
    queryKey,
    queryFn: async () =>
      mergeStaleConversationItem(
        queryClient,
        queryKey,
        await api<ConversationListItem>(`/chat/conversations/direct/${userId}`, { method: 'POST' }),
      ),
    enabled: userId.length > 0 && !removed && (options.enabled ?? true),
    // 404 — уволенный без истории переписки (#343): ответ окончательный.
    retry: (failureCount, error) =>
      !(error instanceof ApiError && error.status === 404) && failureCount < 1,
  });
}
