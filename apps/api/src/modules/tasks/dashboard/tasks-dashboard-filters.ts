import { Permission, type DashboardCrossFilters } from '@nodus/contracts';

import type { Prisma } from '../../../generated/prisma/client.js';
import { toCompanyDateBounds } from '../../../core/ports/dashboard-period.js';
import type { Viewer } from '../access/task-visibility.js';

/** Контекст 4-уровневой видимости списаний времени `time_entries` (Harvest/Tempo/Clockify, #1843). */
export interface TimeEntriesAccessScope {
  readonly viewer: Viewer;
  /** Проекты, где актор — руководитель/помощник (ГИП) или держатель `project.manage`. */
  readonly supervisedProjectIds: readonly string[];
  /** Принудительная рамка «Только мои данные» (`scopeContext.kind === 'personal'`). */
  readonly personalOnly?: boolean;
  /** Рамка проекта/портфеля (`scopeContext`), ограничивающая прямые списания без `task_id`. */
  readonly scopeProjectIds?: readonly string[] | null;
}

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
 * Строит 4-уровневый RLS-предикат авторства `time_entries` (#1843, I8):
 * - при `personalOnly` — строго `userId = viewer.id` (даже для руководителей/ГИПов/директоров);
 * - при `task.view_all` — все видимые записи компании;
 * - иначе: свои списания OR подчинённые по оргструктуре OR участники проектов руководства (ГИП/помощник).
 */
function buildTimeEntriesOwnershipWhere(
  access: TimeEntriesAccessScope,
): Prisma.TimeEntryWhereInput | null {
  if (access.personalOnly) {
    return { userId: access.viewer.id };
  }
  if (access.viewer.permissions.includes(Permission.TASK_VIEW_ALL)) {
    return null;
  }
  const allowedUserIds = [access.viewer.id, ...access.viewer.subordinateIds];
  const branches: Prisma.TimeEntryWhereInput[] = [{ userId: { in: allowedUserIds } }];
  if (access.supervisedProjectIds.length > 0) {
    const supIds = [...access.supervisedProjectIds];
    branches.push({ projectId: { in: supIds } });
    branches.push({ task: { projectId: { in: supIds } } });
  }
  return branches.length === 1 ? branches[0]! : { OR: branches };
}

/**
 * Фильтр закрытых записей `time_entries` (ручные + остановленные таймеры) с
 * учётом 4-уровневой RLS, календарных дат `@db.Date` в поясе компании и
 * прямых списаний без `task_id` (#1201, #1843).
 */
export function buildClosedTimeWhere(
  taskWhere: Prisma.TaskWhereInput,
  from: Date | null,
  to: Date,
  userId?: string,
  deptUserIds?: readonly string[],
  access?: TimeEntriesAccessScope,
  opts?: { exclusiveEnd?: boolean; taskFiltersActive?: boolean; projectIdFilter?: string },
): Prisma.TimeEntryWhereInput {
  // Принудительный fail-closed при рамке «Только мои данные» и чужом фильтре `userId`.
  if (access?.personalOnly && userId && userId !== access.viewer.id) {
    return { id: { in: [] } };
  }
  const effectiveUserId = access?.personalOnly ? access.viewer.id : userId;
  const userFilter: Prisma.TimeEntryWhereInput =
    effectiveUserId && deptUserIds !== undefined
      ? { userId: { in: deptUserIds.includes(effectiveUserId) ? [effectiveUserId] : [] } }
      : effectiveUserId
        ? { userId: effectiveUserId }
        : deptUserIds !== undefined
          ? { userId: { in: [...deptUserIds] } }
          : {};

  const dateBounds = toCompanyDateBounds(from, to, { exclusiveEnd: opts?.exclusiveEnd });
  const dateFilter: Prisma.TimeEntryWhereInput = dateBounds.from
    ? { date: { gte: dateBounds.from, lte: dateBounds.to } }
    : {};

  // Записи, привязанные к задаче, проходят полный RBAC задач; записи без задачи допускаются
  // только если не активны фильтры по полям задачи (статус/приоритет/тип) и проект не скрыт.
  const withTaskBranch: Prisma.TimeEntryWhereInput = {
    taskId: { not: null },
    task: taskWhere,
  };
  let entityBranch: Prisma.TimeEntryWhereInput = withTaskBranch;
  if (access && !opts?.taskFiltersActive) {
    const noTaskConds: Prisma.TimeEntryWhereInput[] = [{ taskId: null }];
    if (access.viewer.hiddenProjectIds.length > 0) {
      noTaskConds.push({
        OR: [{ projectId: null }, { projectId: { notIn: [...access.viewer.hiddenProjectIds] } }],
      });
    }
    if (access.scopeProjectIds !== undefined && access.scopeProjectIds !== null) {
      noTaskConds.push({ projectId: { in: [...access.scopeProjectIds] } });
    }
    if (opts?.projectIdFilter) {
      noTaskConds.push({ projectId: opts.projectIdFilter });
    }
    entityBranch = { OR: [withTaskBranch, { AND: noTaskConds }] };
  }

  const ownership = access ? buildTimeEntriesOwnershipWhere(access) : null;
  const andParts: Prisma.TimeEntryWhereInput[] = [
    { OR: [{ method: 'manual' }, { endedAt: { not: null } }] },
    entityBranch,
  ];
  if (Object.keys(dateFilter).length > 0) andParts.push(dateFilter);
  if (Object.keys(userFilter).length > 0) andParts.push(userFilter);
  if (ownership) andParts.push(ownership);

  return { AND: andParts };
}
