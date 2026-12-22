import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ChatMessage, Paginated, UserRef } from '@nodus/contracts';

import { chatKeys } from './chat-keys.js';
import { extractThreadMentionAuthors } from './composer-mentions.js';
import { useConversationMembers } from './manage-api.js';

/** Защитный предел автоподгрузки страниц состава (20 × 100 = 2000 участников, #1753). */
export const MAX_MEMBER_PAGES = 20;

const THREAD_SCOPE_PREFIX = 'thread:';

/** Извлекает id корневого сообщения треда из scope композера (`thread:<uuid>`). */
export function threadRootIdFromScope(scope: string | null | undefined): string | null {
  if (!scope || !scope.startsWith(THREAD_SCOPE_PREFIX)) return null;
  const rootId = scope.slice(THREAD_SCOPE_PREFIX.length);
  return rootId.length > 0 ? rootId : null;
}

/**
 * Загружает ВСЕ страницы участников беседы для автокомплита упоминаний (#1753):
 * прежний срез `pages[0]` терял сотрудников после 100-го (в «Новостях компании»
 * ~170 человек), из-за чего они помечались ложным «не в беседе». Возвращает
 * дедуплицированный список и признак `settled` (все страницы догружены).
 */
export function useAllConversationMemberRefs(
  conversationId: string | undefined,
  enabled = true,
): {
  memberRefs: UserRef[];
  membersSettled: boolean;
} {
  const active = Boolean(conversationId) && enabled;
  const members = useConversationMembers(conversationId ?? '', '', {
    enabled: active,
  });
  const {
    hasNextPage,
    isFetching,
    isFetchingNextPage,
    isError,
    isFetchNextPageError,
    isSuccess,
    fetchNextPage,
  } = members;
  const pageCount = members.data?.pages.length ?? 0;

  useEffect(() => {
    // Предохранитель от бесконечного шторма запросов (#1753): при ошибке загрузки
    // следующей страницы TanStack Query сохраняет `hasNextPage = true` и сбрасывает
    // `isFetchingNextPage` в `false`, поэтому обязательно проверяем `isError`/`isFetchNextPageError`.
    // `cancelRefetch: false` защищает от отмены летящего запроса при двух одновременных хостах.
    if (!active || !hasNextPage || isFetching || isFetchingNextPage) return;
    if (isError || isFetchNextPageError) return;
    if (pageCount >= MAX_MEMBER_PAGES) return;
    void fetchNextPage({ cancelRefetch: false });
  }, [
    active,
    hasNextPage,
    isFetching,
    isFetchingNextPage,
    isError,
    isFetchNextPageError,
    pageCount,
    fetchNextPage,
  ]);

  const memberRefs = useMemo<UserRef[]>(() => {
    const seen = new Set<string>();
    const result: UserRef[] = [];
    for (const page of members.data?.pages ?? []) {
      if (!page || !Array.isArray(page.items)) continue;
      for (const member of page.items) {
        if (!member?.user?.id || seen.has(member.user.id)) continue;
        seen.add(member.user.id);
        result.push(member.user);
      }
    }
    return result;
  }, [members.data]);

  // При ошибке или достижении MAX_MEMBER_PAGES завершаем ожидание, чтобы кандидаты
  // не зависали бесконечно в состоянии `membershipPending`.
  const settled =
    !active ||
    isError ||
    isFetchNextPageError ||
    (isSuccess && (!hasNextPage || pageCount >= MAX_MEMBER_PAGES));
  return { memberRefs, membersSettled: settled };
}

/**
 * Реактивно читает публичных авторов текущего треда из кэша `chatKeys.thread` (#1753).
 * Используются только уже загруженные сообщения (автор поста и авторы ответов):
 * скрытая таблица `thread_participants` (кнопка «Следить») сюда не попадает.
 */
export function useCachedThreadMentionAuthors(
  conversationId: string | undefined,
  threadRootId: string | null | undefined,
): UserRef[] {
  const queryClient = useQueryClient();
  const enabled = Boolean(conversationId && threadRootId);

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!enabled || !conversationId || !threadRootId) return () => {};
      const key = chatKeys.thread(conversationId, threadRootId);
      const serialized = JSON.stringify(key);
      return queryClient.getQueryCache().subscribe((event) => {
        if (JSON.stringify(event.query.queryKey) === serialized) onStoreChange();
      });
    },
    [queryClient, enabled, conversationId, threadRootId],
  );

  const getSnapshot = useCallback(() => {
    if (!enabled || !conversationId || !threadRootId) return undefined;
    return queryClient.getQueryData<Paginated<ChatMessage>>(
      chatKeys.thread(conversationId, threadRootId),
    )?.items;
  }, [queryClient, enabled, conversationId, threadRootId]);

  const items = useSyncExternalStore(subscribe, getSnapshot, () => undefined);
  return useMemo(
    () => (threadRootId ? extractThreadMentionAuthors(items, threadRootId) : []),
    [items, threadRootId],
  );
}
