import { useInfiniteQuery } from '@tanstack/react-query';
import type { FolderListItem, ListResult, TaskListItem } from '@nodus/contracts';

import { api } from '../api-client.js';
import { projectsKeys } from '../api/projects-list.js';
import { tasksKeys } from '../api/tasks-keys.js';
import {
  applyExtParams,
  hasListExtParams,
  type ListExtParams,
} from '../views/list-ext/list-ext-query.js';

/**
 * Запросы страниц для вкладки-источника «Сохранённый список» (#637) в слое `shared`:
 * рамка (`projectId` и/или `nodeId`) жёстко фиксирована в query-параметрах и не снимается
 * фильтрами панели.
 */

/** Постраничная выборка задач в принудительной рамке проекта и/или папки. */
export function useScopedTaskPages(
  scope: { projectId?: string | null; nodeId?: string | null },
  search?: string,
  ext?: ListExtParams,
) {
  const query = search?.trim() ?? '';
  const extActive = ext !== undefined && hasListExtParams(ext);
  const extKey = extActive ? JSON.stringify(ext) : undefined;
  const enabled = Boolean(scope.projectId || scope.nodeId);

  return useInfiniteQuery({
    queryKey: [
      ...tasksKeys.listPages({
        projectId: scope.projectId ?? undefined,
        search: query || undefined,
      }),
      'card-tab-scope',
      scope.nodeId ?? null,
      ...(extKey ? [{ ext: extKey }] : []),
    ],
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ scope: 'all', limit: '100' });
      if (scope.projectId) params.set('projectId', scope.projectId);
      if (scope.nodeId) params.set('nodeId', scope.nodeId);
      if (query) params.set('search', query);
      if (pageParam) params.set('cursor', pageParam);
      if (extActive) applyExtParams(params, ext!);
      return api<ListResult<TaskListItem>>(`/tasks?${params.toString()}`);
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled,
  });
}

/** Постраничная выборка папок проекта для вкладки «Сохранённый список». */
export function useScopedFolderPages(projectId: string | null | undefined, ext?: ListExtParams) {
  const extActive = ext !== undefined && hasListExtParams(ext);
  const extKey = extActive ? JSON.stringify(ext) : undefined;
  const id = projectId ?? '';

  return useInfiniteQuery({
    queryKey: [
      ...projectsKeys.all,
      id,
      'folders',
      'card-tab-scope',
      ...(extKey ? [{ ext: extKey }] : []),
    ],
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ limit: '50' });
      if (pageParam) params.set('cursor', pageParam);
      if (extActive) applyExtParams(params, ext!);
      return api<ListResult<FolderListItem>>(`/projects/${id}/folders?${params.toString()}`);
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled: id.length > 0,
  });
}
