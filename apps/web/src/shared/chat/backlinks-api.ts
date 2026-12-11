import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type {
  BacklinksCount,
  BacklinksPage,
  ConversationListItem,
  EntityBacklinkItem,
  EntityMentionKind,
} from '@nodus/contracts';

import { api, ApiError } from '../api-client.js';
import { useModuleEnabled } from '../api/module-available.js';
import { chatKeys } from './chat-keys.js';

/** Цель раздела «Обратные ссылки» в правой панели сущности (#1395). */
export interface BacklinkTarget {
  kind: EntityMentionKind;
  id: string;
}

/** Ключи TanStack Query для счётчика и списка «Обратные ссылки» (#1395). */
export const backlinksKeys = {
  all: [...chatKeys.all, 'backlinks'] as const,
  target: (kind: EntityMentionKind, id: string) => [...backlinksKeys.all, kind, id] as const,
  count: (kind: EntityMentionKind, id: string) =>
    [...backlinksKeys.all, kind, id, 'count'] as const,
  list: (kind: EntityMentionKind, id: string) => [...backlinksKeys.all, kind, id, 'list'] as const,
};

/** Извлекает цель обратных ссылок из метаданных беседы сущности (задача, письмо, проект, папка). */
export function backlinkTargetFromConversation(
  conversation?: ConversationListItem | null,
): BacklinkTarget | null {
  if (!conversation) return null;
  if (conversation.type === 'task' && conversation.task?.id) {
    return { kind: 'task', id: conversation.task.id };
  }
  if (conversation.type === 'letter' && conversation.letter?.id) {
    return { kind: 'letter', id: conversation.letter.id };
  }
  if (
    (conversation.type === 'project_channel' || conversation.type === 'project_chat') &&
    conversation.project?.id
  ) {
    return { kind: 'project', id: conversation.project.id };
  }
  if (conversation.type === 'project_node' && conversation.node?.id) {
    return { kind: 'project_node', id: conversation.node.id };
  }
  return null;
}

function retryNon404(count: number, error: unknown): boolean {
  return !(error instanceof ApiError && error.status === 404) && count < 2;
}

/** Счётчик видимых зрителю обратных ссылок на сущность (`GET /chat/backlinks/count`, #1395). */
export function useEntityBacklinksCount(target: BacklinkTarget | null, enabled = true) {
  const chatEnabled = useModuleEnabled('chat', 'chat');
  return useQuery({
    queryKey: target ? backlinksKeys.count(target.kind, target.id) : [...backlinksKeys.all, 'none'],
    queryFn: () => {
      const params = new URLSearchParams({
        entityKind: target!.kind,
        entityId: target!.id,
      });
      return api<BacklinksCount>(`/chat/backlinks/count?${params.toString()}`);
    },
    enabled: chatEnabled && enabled && target !== null && target.id.length > 0,
    retry: retryNon404,
  });
}

/** Курсорный список видимых зрителю обратных ссылок на сущность (`GET /chat/backlinks`, #1395). */
export function useEntityBacklinks(target: BacklinkTarget | null, enabled = true) {
  const chatEnabled = useModuleEnabled('chat', 'chat');
  return useInfiniteQuery({
    queryKey: target
      ? backlinksKeys.list(target.kind, target.id)
      : [...backlinksKeys.all, 'none-list'],
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({
        entityKind: target!.kind,
        entityId: target!.id,
        limit: '30',
      });
      if (pageParam) params.set('cursor', pageParam);
      return api<BacklinksPage>(`/chat/backlinks?${params.toString()}`);
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled: chatEnabled && enabled && target !== null && target.id.length > 0,
    retry: retryNon404,
  });
}

/** Плоский список загруженных обратных ссылок (склейка страниц). */
export function backlinkItems(query: ReturnType<typeof useEntityBacklinks>): EntityBacklinkItem[] {
  return (query.data?.pages ?? []).flatMap((page) => page.items);
}
