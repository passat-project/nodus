import type { TaskListMode } from '@nodus/contracts';

import type { Prisma } from '../../../generated/prisma/client.js';
import { visibleTasksWhere, type Viewer } from '../access/task-visibility.js';

/**
 * Условие видимости и среза режима экрана «Задачи» (#438):
 * - `my_actions`: видимые задачи ∩ держатель в `task_action_holders`;
 * - `all_mine` без узкой роли: моё участие ∪ (видимые ∩ держатель шага), чтобы
 *   согласующий (например, в «Переработке») сразу видел заявку в «Все мои»;
 * - `all` или `role=decider`: все доступные;
 * - без `mode`: прежний `scope` (`mine` | `all`).
 */
export function taskModeWhere(
  viewer: Viewer,
  userId: string,
  q: { mode?: TaskListMode; role?: string; scope: 'mine' | 'all' },
): Prisma.TaskWhereInput[] {
  const isMyActions = q.mode === 'my_actions';
  const includeHoldersInMine = q.mode === 'all_mine' && !q.role;
  const scope: 'mine' | 'all' =
    isMyActions || q.mode === 'all' || q.role === 'decider'
      ? 'all'
      : q.mode === 'all_mine'
        ? 'mine'
        : q.scope;
  const base: Prisma.TaskWhereInput = includeHoldersInMine
    ? {
        OR: [
          visibleTasksWhere(viewer, 'mine'),
          {
            AND: [visibleTasksWhere(viewer, 'all'), { actionHolders: { some: { userId } } }],
          },
        ],
      }
    : visibleTasksWhere(viewer, scope);
  const parts: Prisma.TaskWhereInput[] = [base];
  if (isMyActions) parts.push({ actionHolders: { some: { userId } } });
  return parts;
}
