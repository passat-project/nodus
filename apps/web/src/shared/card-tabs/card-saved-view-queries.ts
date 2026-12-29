import { useInfiniteQuery } from '@tanstack/react-query';
import type { FolderListItem, ListResult, TaskListItem, TaskListMode } from '@nodus/contracts';

import { api } from '../api-client.js';
import { projectsKeys } from '../api/projects-list.js';
import { tasksKeys } from '../api/tasks-keys.js';
import type { FilterState } from '../views/list-filters.js';
import {
  applyExtParams,
  hasListExtParams,
  type ListExtParams,
} from '../views/list-ext/list-ext-query.js';

/** Серверные параметры пресетов задач (передаются отдельными query-параметрами, не в `filterTree`, #1919). */
export interface ScopedTaskFilterParams {
  mode?: TaskListMode;
  role?: 'assignee' | 'creator' | 'coexecutor' | 'observer' | 'decider';
  overdue?: boolean;
  recentClosedDays?: number;
}

/** Извлекает серверные query-параметры пресетов задач (`mode`/`role`/`overdue`/`recentClosedDays`)
 *  из состояния панели фильтров для вкладок «Сохранённый список» (#1919). */
export function extractScopedTaskFilterParams(
  filters: FilterState,
  closedSliceDays: number | null,
  hasMainTree: boolean,
): ScopedTaskFilterParams | undefined {
  const rawScope = filters.scope;
  const mode =
    rawScope === 'my_actions' ||
    rawScope === 'my_unread' ||
    rawScope === 'my_overdue' ||
    rawScope === 'all'
      ? rawScope
      : undefined;
  const rawRole = filters.role;
  const role =
    rawRole === 'assignee' ||
    rawRole === 'creator' ||
    rawRole === 'coexecutor' ||
    rawRole === 'observer' ||
    rawRole === 'decider'
      ? rawRole
      : rawRole === 'participant'
        ? 'coexecutor'
        : undefined;
  const overdue = filters.overdue === 'yes' ? true : undefined;
  const recentClosedDays = closedSliceDays !== null && hasMainTree ? closedSliceDays : undefined;
  if (!mode && !role && !overdue && !recentClosedDays) return undefined;
  return {
    ...(mode ? { mode } : {}),
    ...(role ? { role } : {}),
    ...(overdue ? { overdue } : {}),
    ...(recentClosedDays ? { recentClosedDays } : {}),
  };
}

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
  taskFilter?: ScopedTaskFilterParams,
) {
  const query = search?.trim() ?? '';
  const extActive = ext !== undefined && hasListExtParams(ext);
  const extKey = extActive ? JSON.stringify(ext) : undefined;
  const hasTaskFilter = Boolean(
    taskFilter?.mode || taskFilter?.role || taskFilter?.overdue || taskFilter?.recentClosedDays,
  );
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
      ...(hasTaskFilter ? [{ taskFilter }] : []),
    ],
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ scope: 'all', limit: '100' });
      if (scope.projectId) params.set('projectId', scope.projectId);
      if (scope.nodeId) params.set('nodeId', scope.nodeId);
      if (taskFilter?.mode) params.set('mode', taskFilter.mode);
      if (taskFilter?.role) params.set('role', taskFilter.role);
      if (taskFilter?.overdue) params.set('overdue', 'true');
      if (taskFilter?.recentClosedDays) {
        params.set('recentClosedDays', String(taskFilter.recentClosedDays));
      }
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
