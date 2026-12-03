import type { DashboardCrossFilters } from '@nodus/contracts';

import type { Prisma } from '../../../generated/prisma/client.js';

/**
 * Накладывает кросс-фильтры полотна на задачи строго поверх RBAC-границы
 * через `AND` (инвариант I8 не ослабляется, #1201).
 */
export function applyTaskCrossFilters(
  base: Prisma.TaskWhereInput,
  filters?: DashboardCrossFilters,
  deptUserIds?: readonly string[],
): Prisma.TaskWhereInput {
  if (!filters && !deptUserIds) return base;
  const extra: Prisma.TaskWhereInput[] = [];
  if (filters?.projectId) extra.push({ projectId: filters.projectId });
  if (filters?.taskStatus) extra.push({ systemState: filters.taskStatus });
  if (filters?.taskPriority) extra.push({ priority: filters.taskPriority });
  if (filters?.taskTypeId) extra.push({ typeId: filters.taskTypeId });
  if (filters?.userId) {
    extra.push({
      OR: [{ assigneeId: filters.userId }, { creatorId: filters.userId }],
    });
  }
  if (deptUserIds !== undefined) {
    extra.push({ assigneeId: { in: [...deptUserIds] } });
  }
  return extra.length > 0 ? { AND: [base, ...extra] } : base;
}

/**
 * Фильтр закрытых записей `time_entries` (ручные + остановленные таймеры) с
 * учётом пересечения фильтров `userId` и `departmentId` (#1201).
 */
export function buildClosedTimeWhere(
  taskWhere: Prisma.TaskWhereInput,
  from: Date | null,
  to: Date,
  userId?: string,
  deptUserIds?: readonly string[],
): Prisma.TimeEntryWhereInput {
  const userFilter: Prisma.TimeEntryWhereInput =
    userId && deptUserIds !== undefined
      ? { userId: { in: deptUserIds.includes(userId) ? [userId] : [] } }
      : userId
        ? { userId }
        : deptUserIds !== undefined
          ? { userId: { in: [...deptUserIds] } }
          : {};
  return {
    OR: [{ method: 'manual' }, { endedAt: { not: null } }],
    ...(from ? { date: { gte: from, lte: to } } : {}),
    ...userFilter,
    task: taskWhere,
  };
}
