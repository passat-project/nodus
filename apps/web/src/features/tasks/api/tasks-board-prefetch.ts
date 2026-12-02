import type { QueryClient } from '@tanstack/react-query';
import type { Paginated, TaskListItem, TaskListMode } from '@nodus/contracts';

import { api } from '../../../shared/api-client.js';
import { taskStagesOptions } from '../../../shared/api/task-stages.js';
import { tasksKeys } from '../../../shared/api/tasks-keys.js';
import { kanbanColumnKey } from '../../../shared/lib/board/kanban-column-key.js';
import { buildSystemStateColumns } from '../../../shared/lib/board/merged-columns.js';
import { KANBAN_FEED_LIMIT } from '../../../shared/ui/board/kanban-feed-limit.js';

/** Срез этапа «Итог» на канбане (дней с момента завершения, #438). */
export const KANBAN_RECENT_CLOSED_DAYS = 14;

/** Ключ кэша доски задач по режиму, уточнению роли, типу и поиску (#438). */
export function tasksBoardKey(params: {
  mode: TaskListMode;
  role?: 'assignee' | 'creator' | 'coexecutor' | 'observer' | 'decider';
  typeId?: string;
  search?: string;
}) {
  const scope = [
    params.mode,
    params.role ? `role:${params.role}` : '',
    params.typeId ? `type:${params.typeId}` : '',
  ]
    .filter(Boolean)
    .join('|');
  return tasksKeys.kanban(`board:${scope}`, params.search?.trim() || undefined);
}

/** URL фида объединённой колонки канбана (#438). */
export function tasksBoardFeedUrl(params: {
  stageIds: readonly string[];
  mode: TaskListMode;
  role?: 'assignee' | 'creator' | 'coexecutor' | 'observer' | 'decider';
  typeId?: string;
  cursor: string | null;
  limit: number;
  search?: string;
  recentClosedDays?: number;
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
  if (params.includePrimaryAction) qs.set('includePrimaryAction', 'true');
  return `/tasks?${qs.toString()}`;
}

/**
 * Прогрев доски «Моих действий» в кэш заранее (#438/#1051): заменяет
 * снятый `prefetchPersonalBoard` (эндпоинты «Моего плана» больше не вызываются).
 */
export async function prefetchTasksBoard(queryClient: QueryClient): Promise<void> {
  const stageFilter = {
    mode: 'my_actions' as const,
    recentClosedDays: KANBAN_RECENT_CLOSED_DAYS,
  };
  const stages = await queryClient.fetchQuery(taskStagesOptions(stageFilter)).catch(() => []);
  const columns = buildSystemStateColumns(stages, { hideEmptyClosed: true });
  const board = tasksBoardKey({ mode: 'my_actions' });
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
                  mode: 'my_actions',
                  cursor: null,
                  limit: KANBAN_FEED_LIMIT,
                  recentClosedDays:
                    col.systemState === 'closed' ? KANBAN_RECENT_CLOSED_DAYS : undefined,
                  includePrimaryAction: true,
                }),
              ),
            staleTime: 30_000,
          })
          .catch(() => undefined),
      ),
  );
}
