import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type {
  ConversationVaultPage,
  FavoriteSources,
  VaultCounts,
  VaultItem,
  VaultItemType,
} from '@nodus/contracts';

import { api } from '../api-client.js';
import { chatKeys } from './chat-keys.js';
import { favoriteKeys } from './favorites-api.js';

/**
 * API-слой витрины беседы (#211): серверные списки вложений/ссылок панели
 * «О чате» (НЕ лента — вложение за пределами загруженного окна видно) и
 * источники «Избранного» (Ф3). Панель — read-only: мутаций нет, живость —
 * WS-инвалидациями `chat.message_*` / `chat.favorite_*`.
 */

export const vaultKeys = {
  all: [...chatKeys.all, 'vault'] as const,
  /** Секция витрины: беседа + тип (счётчики приезжают в каждом ответе). */
  list: (conversationId: string, type: VaultItemType, threadRootId: string | null) =>
    [...vaultKeys.all, 'list', conversationId, type, threadRootId] as const,
  /** Счётчики категорий (панель-профиль, реф Telegram). */
  counts: (conversationId: string) => [...vaultKeys.all, 'counts', conversationId] as const,
  /** Агрегированная витрина проекта («О проекте», #1510). */
  projectList: (projectId: string, type: VaultItemType) =>
    [...vaultKeys.all, 'project-list', projectId, type] as const,
  /** Агрегированные счётчики витрины проекта (#1510). */
  projectCounts: (projectId: string) => [...vaultKeys.all, 'project-counts', projectId] as const,
};

/** Источники «Избранного» (панель чата «Избранное», Ф3). */
export const favoriteSourcesKey = [...favoriteKeys.all, 'sources'] as const;

/** Счётчики категорий витрины — O(1) из денормализованных stats (модель
 *  Telegram getSearchCounters); WS-инвалидации message_* накрывают префиксом. */
export function useConversationVaultCounts(conversationId: string, enabled = true) {
  return useQuery({
    queryKey: vaultKeys.counts(conversationId),
    queryFn: () => api<VaultCounts>(`/chat/conversations/${conversationId}/attachments/counts`),
    enabled: enabled && conversationId.length > 0,
  });
}

/** Страницы секции витрины (картинки/видео/аудио/файлы/ссылки). */
export function useConversationVault(
  conversationId: string,
  type: VaultItemType,
  threadRootId: string | null,
  enabled = true,
) {
  return useInfiniteQuery({
    queryKey: vaultKeys.list(conversationId, type, threadRootId),
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ type, limit: '60' });
      if (pageParam) params.set('cursor', pageParam as string);
      if (threadRootId) params.set('threadRootId', threadRootId);
      return api<ConversationVaultPage>(
        `/chat/conversations/${conversationId}/attachments?${params.toString()}`,
      );
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled: enabled && conversationId.length > 0,
  });
}

/** Агрегированные счётчики витрины по всем доступным веткам проекта («О проекте», #1510). */
export function useProjectVaultCounts(projectId: string, enabled = true) {
  return useQuery({
    queryKey: vaultKeys.projectCounts(projectId),
    queryFn: () => api<VaultCounts>(`/chat/projects/${projectId}/attachments/counts`),
    enabled: enabled && projectId.length > 0,
  });
}

/** Страницы агрегированной витрины проекта (фото/видео/аудио/файлы/ссылки, #1510). */
export function useProjectVault(projectId: string, type: VaultItemType, enabled = true) {
  return useInfiniteQuery({
    queryKey: vaultKeys.projectList(projectId, type),
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ type, limit: '60' });
      if (pageParam) params.set('cursor', pageParam as string);
      return api<ConversationVaultPage>(
        `/chat/projects/${projectId}/attachments?${params.toString()}`,
      );
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled: enabled && projectId.length > 0,
  });
}

/** Сводка источников «Избранного» текущего пользователя.
 *  Инвалидируется явно по WS `chat.favorite_*` и мутациям, поэтому держим
 *  повышенный `staleTime`, чтобы открытие панелей не плодило лишних SQL (#1691). */
export function useFavoriteSources(enabled = true) {
  return useQuery({
    queryKey: favoriteSourcesKey,
    queryFn: () => api<FavoriteSources>('/chat/favorites/sources'),
    enabled,
    staleTime: 5 * 60_000,
  });
}

/** Точный серверный счётчик личных закладок в конкретной беседе (#1691). */
export function useConversationFavoritesCount(conversationId?: string | null, enabled = true) {
  const sources = useFavoriteSources(enabled && Boolean(conversationId));
  if (!conversationId) return 0;
  return (
    sources.data?.sources.find((source) => source.conversationId === conversationId)?.count ?? 0
  );
}

/** Плоский список элементов секции (склейка страниц). */
export function vaultItems(query: ReturnType<typeof useConversationVault>): VaultItem[] {
  return (query.data?.pages ?? []).flatMap((page) => page.items);
}
