import { statesOfPhase, type TaskListMode, type TaskStagesQuery } from '@nodus/contracts';

import type { Prisma } from '../../../generated/prisma/client.js';
import { visibleTasksWhere, type Viewer } from '../access/task-visibility.js';

/**
 * Условие видимости и среза режима экрана «Задачи» (#438, #1511, #2028):
 * - `my_actions`: видимые задачи ∩ держатель в `task_action_holders`;
 * - `my_unread`: 1:1 со счётчиком `GET /tasks/counters.unreadMessages` (видимые незакрытые
 *   задачи, где у пользователя есть непрочитанные сообщения в чате задачи);
 * - `my_overdue`: 1:1 со счётчиком `GET /tasks/counters.overdue` (открытая просроченная
 *   задача, где пользователь — исполнитель, постановщик, соисполнитель или держатель шага,
 *   без наблюдателей и чужих задач);
 * - `all_mine` без узкой роли: моё участие ∪ (видимые ∩ держатель шага);
 * - `all` или `role=decider`: все доступные;
 * - без `mode`: прежний `scope` (`mine` | `all`).
 */
export function taskModeWhere(
  viewer: Viewer,
  userId: string,
  q: { mode?: TaskListMode; role?: string; scope: 'mine' | 'all' },
  now: Date = new Date(),
  unreadTaskIds?: readonly string[],
): Prisma.TaskWhereInput[] {
  const isMyActions = q.mode === 'my_actions';
  const isMyUnread = q.mode === 'my_unread';
  const isMyOverdue = q.mode === 'my_overdue';
  const includeHoldersInMine = q.mode === 'all_mine' && !q.role;
  const scope: 'mine' | 'all' =
    isMyActions || isMyUnread || isMyOverdue || q.mode === 'all' || q.role === 'decider'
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
  if (isMyUnread) {
    parts.push({
      systemState: { not: 'closed' },
      id: { in: [...(unreadTaskIds ?? [])] },
    });
  }
  if (isMyOverdue) {
    parts.push({
      systemState: { in: statesOfPhase('open') },
      deadline: { lt: now },
      OR: [
        { assigneeId: userId },
        { creatorId: userId },
        { participants: { some: { userId, role: 'coexecutor' } } },
        { actionHolders: { some: { userId } } },
      ],
    });
  }
  return parts;
}

/** Собирает Prisma-фильтр для счётчиков стадий экрана «Задачи» (#378, #438, #1511, #2028). */
export function taskStagesWhere(
  viewer: Viewer,
  userId: string,
  q: TaskStagesQuery,
  now: Date,
  unreadTaskIds?: readonly string[],
): Prisma.TaskWhereInput {
  const and: Prisma.TaskWhereInput[] = taskModeWhere(viewer, userId, q, now, unreadTaskIds);
  if (q.role === 'decider') {
    and.push({ id: { in: [...(viewer.deciderTaskIds ?? [])] } });
  } else if (q.role === 'assignee') {
    and.push({ assigneeId: userId });
  } else if (q.role === 'creator') {
    and.push({ creatorId: userId });
  } else if (q.role === 'coexecutor' || q.role === 'observer') {
    and.push({ participants: { some: { userId, role: q.role } } });
  }
  if (q.projectId) {
    and.push(
      viewer.hiddenProjectIds.includes(q.projectId)
        ? { id: { in: [] } }
        : { projectId: q.projectId },
    );
  }
  if (q.typeId) and.push({ typeId: q.typeId });
  if (q.recentClosedDays) {
    const cutoff = new Date(now.getTime() - q.recentClosedDays * 86_400_000);
    and.push({ OR: [{ systemState: { not: 'closed' } }, { completedAt: { gte: cutoff } }] });
  }
  return { AND: and };
}
