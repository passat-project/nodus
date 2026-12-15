import type { QueryClient } from '@tanstack/react-query';
import type { FilterGroup, Paginated, TaskListItem, TaskListMode } from '@nodus/contracts';

import { api } from '../../../shared/api-client.js';
import { taskStagesOptions } from '../../../shared/api/task-stages.js';
import { tasksKeys } from '../../../shared/api/tasks-keys.js';
import { kanbanColumnKey } from '../../../shared/lib/board/kanban-column-key.js';
import { buildSystemStateColumns } from '../../../shared/lib/board/merged-columns.js';
import { KANBAN_FEED_LIMIT } from '../../../shared/ui/board/kanban-feed-limit.js';

/** Ключ кэша доски задач по режиму, уточнению роли, типу, фильтру и поиску (#438, #1319). */
export function tasksBoardKey(params: {
  mode: TaskListMode;
  role?: 'assignee' | 'creator' | 'coexecutor' | 'observer' | 'decider';
  typeId?: string;
  search?: string;
  filterKey?: string;
}) {
  const scope = [
    params.mode,
    params.role ? `role:${params.role}` : '',
    params.typeId ? `type:${params.typeId}` : '',
    params.filterKey ? `flt:${params.filterKey}` : '',
  ]
    .filter(Boolean)
    .join('|');
  return tasksKeys.kanban(`board:${scope}`, params.search?.trim() || undefined);
}

/** URL фида объединённой колонки канбана (#438, #1319). */
export function tasksBoardFeedUrl(params: {
  stageIds: readonly string[];
  mode: TaskListMode;
  role?: 'assignee' | 'creator' | 'coexecutor' | 'observer' | 'decider';
  typeId?: string;
  cursor: string | null;
  limit: number;
  search?: string;
  recentClosedDays?: number;
  filterTree?: FilterGroup | null;
  viewId?: string;
  includePrimaryAction?: boolean;
}): string {
  const qs = new URLSearchParams();
  qs.set('view', 'kanban');
  qs.set('mode', params.mode);
  qs.set('limit', String(params.limit));
  if (params.stageIds.length === 1) {
    qs.set('stageId', params.stageIds[0]!);
  } else if (params.stageIds.length > 1) {
    qs.set('stageIds', params.stageIds.join(','));
  }
  if (params.role) qs.set('role', params.role);
  if (params.typeId) qs.set('typeId', params.typeId);
  if (params.search?.trim()) qs.set('search', params.search.trim());
  if (params.cursor) qs.set('cursor', params.cursor);
  if (params.recentClosedDays) qs.set('recentClosedDays', String(params.recentClosedDays));
  if (params.filterTree) qs.set('filterTree', JSON.stringify(params.filterTree));
  if (params.viewId) qs.set('viewId', params.viewId);
  if (params.includePrimaryAction) qs.set('includePrimaryAction', 'true');
  return `/tasks?${qs.toString()}`;
}

/**
 * Прогрев стартовой доски «Все мои» в кэш заранее (#438/#1051): заменяет
 * снятый `prefetchPersonalBoard` (эндпоинты «Моего плана» больше не вызываются).
 */
export async function prefetchTasksBoard(queryClient: QueryClient): Promise<void> {
  const stageFilter = { mode: 'all_mine' as const };
  const stages = await queryClient.fetchQuery(taskStagesOptions(stageFilter)).catch(() => []);
  const columns = buildSystemStateColumns(stages, { hideEmptyClosed: false });
  const board = tasksBoardKey({ mode: 'all_mine' });
  await Promise.all(
    columns
      .filter((col) => col.stageIds.length > 0)
      .map((col) =>
        queryClient
          .prefetchQuery({
            queryKey: kanbanColumnKey(board, col.id),
            queryFn: () =>
              api<Paginated<TaskListItem>>(
                tasksBoardFeedUrl({
                  stageIds: col.stageIds,
                  mode: 'all_mine',
                  cursor: null,
                  limit: KANBAN_FEED_LIMIT,
                  includePrimaryAction: true,
                }),
              ),
            staleTime: 30_000,
          })
          .catch(() => undefined),
      ),
  );
}
