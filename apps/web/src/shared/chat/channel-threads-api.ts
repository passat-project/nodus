import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import type { ChannelThreadItem, ChannelThreadsScope, Paginated } from '@nodus/contracts';

import { api } from '../api-client.js';
import { isDomainMocked } from '../api/api-mock-config.js';
import { useSocketStatusStore } from '../socket/socket-status-store.js';
import { chatKeys } from './chat-keys.js';

const CHANNEL_THREADS_PAGE_SIZE = 30;
const CHANNEL_THREADS_POLL_DISCONNECTED_MS = 25_000;
const CHANNEL_THREADS_POLL_CONNECTED_MS = 60_000;

/**
 * Загружает список обсуждений канала (`GET /chat/conversations/:id/threads`)
 * с курсорной пагинацией, отсортированный по последнему ответу сверху (#1955).
 * `placeholderData: keepPreviousData` исключает мерцание при переключении `Отслеживаю ↔ Все`.
 */
export function useChannelThreads(
  conversationId: string,
  scope: ChannelThreadsScope,
  enabled: boolean,
) {
  const socketConnected = useSocketStatusStore((s) => s.connected);
  const pollMs = isDomainMocked('chat')
    ? (false as const)
    : socketConnected
      ? CHANNEL_THREADS_POLL_CONNECTED_MS
      : CHANNEL_THREADS_POLL_DISCONNECTED_MS;

  return useInfiniteQuery<
    Paginated<ChannelThreadItem>,
    Error,
    { pages: Paginated<ChannelThreadItem>[]; pageParams: (string | undefined)[] },
    ReturnType<typeof chatKeys.channelThreads>,
    string | undefined
  >({
    queryKey: chatKeys.channelThreads(conversationId, scope),
    initialPageParam: undefined,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({
        scope,
        limit: String(CHANNEL_THREADS_PAGE_SIZE),
      });
      if (pageParam) params.set('cursor', pageParam);
      return api<Paginated<ChannelThreadItem>>(
        `/chat/conversations/${conversationId}/threads?${params.toString()}`,
      );
    },
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled: enabled && conversationId.length > 0,
    placeholderData: keepPreviousData,
    refetchOnMount: 'always',
    refetchInterval: pollMs,
    refetchIntervalInBackground: false,
  });
}
