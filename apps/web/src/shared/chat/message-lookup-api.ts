import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import type { ChatMessage, MessageLookupResult } from '@nodus/contracts';

import { api } from '../api-client.js';
import { chatKeys } from './chat-keys.js';

const LOOKUP_CHUNK_SIZE = 50;

/**
 * Живые сообщения беседы по id (#380): окну перехода нужны файлы и
 * сообщения итога, которые могут быть вне загруженной ленты. Только
 * участник беседы (иначе 404); отсутствующие молча выпадают. Инвалидация —
 * общие WS-события сообщений (ключ под `chatKeys.all`).
 */
export function useMessagesLookup(
  conversationId: string | null,
  ids: readonly string[],
  enabled = true,
) {
  const unique = [...new Set(ids)];
  return useQuery({
    queryKey: chatKeys.lookup(conversationId ?? '', unique),
    queryFn: () =>
      api<MessageLookupResult>(
        `/chat/conversations/${conversationId}/messages/lookup?ids=${unique.join(',')}`,
      ),
    enabled: enabled && conversationId !== null && unique.length > 0,
    staleTime: 30_000,
    // Удерживаем уже загруженные сообщения той же беседы при расширении списка `ids`
    // (например, при добавлении файла в «Файлы итога» окна перехода, #2090), чтобы не
    // мигал счётчик файлов и не сбрасывался предзаполненный legacy-текст редактора.
    placeholderData: (previousData, previousQuery) => {
      if (!previousData || unique.length === 0 || !conversationId) return undefined;
      const prevKey = previousQuery?.queryKey;
      return Array.isArray(prevKey) && prevKey[2] === conversationId ? previousData : undefined;
    },
  });
}

/**
 * Батч-загрузка живых сообщений чанками по ≤ 50 ID (убирает N+1 в панели «Все результаты»
 * на задачах с 50–87+ итогами из чата, #1848). Возвращает `Map<messageId, ChatMessage>`.
 * В кэше хранит `MessageLookupResult` (`{ items }`), полностью совместимый с `useMessagesLookup`.
 */
export function useBatchedMessagesLookup(
  conversationId: string | null,
  ids: readonly string[],
  enabled = true,
): ReadonlyMap<string, ChatMessage> {
  const sorted = useMemo(() => [...new Set(ids)].sort(), [ids]);
  const query = useQuery<MessageLookupResult>({
    queryKey: chatKeys.lookup(conversationId ?? '', sorted),
    queryFn: async () => {
      const chunks: string[][] = [];
      for (let i = 0; i < sorted.length; i += LOOKUP_CHUNK_SIZE) {
        chunks.push(sorted.slice(i, i + LOOKUP_CHUNK_SIZE));
      }
      const pages = await Promise.all(
        chunks.map((chunk) =>
          api<MessageLookupResult>(
            `/chat/conversations/${conversationId}/messages/lookup?ids=${chunk.join(',')}`,
          ),
        ),
      );
      return { items: pages.flatMap((page) => page.items) };
    },
    enabled: enabled && conversationId !== null && sorted.length > 0,
    staleTime: 30_000,
  });
  return useMemo(() => {
    const map = new Map<string, ChatMessage>();
    for (const msg of query.data?.items ?? []) map.set(msg.id, msg);
    return map;
  }, [query.data]);
}
