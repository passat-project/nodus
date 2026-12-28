import { Permission, type DashboardCrossFilters, type WidgetQueryBody } from '@nodus/contracts';

import type { Prisma } from '../../../generated/prisma/client.js';
import { toCompanyDateBounds } from '../../../core/ports/dashboard-period.js';
import type { Viewer } from '../access/task-visibility.js';

/** Готовые BI-метрики, читающие фактические списания `time_entries` (требуют 4-уровневую RLS и `supervisedProjectIds`, #1843). */
export const TIME_ENTRY_METRICS: ReadonlySet<string> = new Set([
  'labor_hours_total',
  'labor_hours_trend',
  'labor_by_user',
  'overtime_by_user',
  'projects_top_hours',
  'department_load_vs_norm',
  'labor_plan_vs_fact',
]);

/** Проверяет, нужен ли `resolveSupervisedProjectIds` для builder-запроса (`time_entries` или `tasks.spentHours`, #1843). */
export function needsSupervisedProjectsForBuilder(query: WidgetQueryBody): boolean {
  const bq =
    query.kind === 'pivot' || query.kind === 'table'
      ? query.builderQuery
      : 'builderQuery' in query
        ? query.builderQuery
        : undefined;
  if (!bq) return false;
  if (bq.entity === 'time_entries') return true;
  if (bq.entity !== 'tasks') return false;
  if (bq.groupBy?.field === 'spentHours' || bq.seriesBy?.field === 'spentHours') return true;
  if (bq.measures.some((m) => m.field === 'spentHours')) return true;
  if (bq.columns?.includes('spentHours')) return true;
  if (bq.where.some((c) => 'field' in c && String(c.field) === 'spentHours')) return true;
  return false;
}

/** Проверяет, нужен ли `resolveSupervisedProjectIds` для drill-down по виджету (#1843). */
export function needsSupervisedProjectsForDrilldown(query: WidgetQueryBody): boolean {
  return (
    needsSupervisedProjectsForBuilder(query) ||
    ('metric' in query && TIME_ENTRY_METRICS.has(query.metric))
  );
}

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

/** Проверяет (без учёта регистра UUID), входит ли `projectId` в список скрытых проектов актора. */
function isHiddenProject(
  projectId: string | undefined,
  hiddenProjectIds?: readonly string[],
): boolean {
  if (!projectId || !hiddenProjectIds || hiddenProjectIds.length === 0) return false;
  const target = projectId.toLowerCase();
  return hiddenProjectIds.some((id) => id.toLowerCase() === target);
}

/**
 * Накладывает кросс-фильтры полотна на задачи строго поверх RBAC-границы
 * через `AND` (инвариант I8 не ослабляется, #1201, #1918).
 * Если `filters.projectId` входит в `hiddenProjectIds` актора, возвращает fail-closed
 * предикат (как для несуществующего UUID), исключая оракул скрытых проектов (#1794).
 */
export function applyTaskCrossFilters(
  base: Prisma.TaskWhereInput,
  filters?: DashboardCrossFilters,
  deptUserIds?: readonly string[],
  hiddenProjectIds?: readonly string[],
): Prisma.TaskWhereInput {
  if (!filters && !deptUserIds) return base;
  if (isHiddenProject(filters?.projectId, hiddenProjectIds)) {
    return { id: { in: [] } };
  }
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
 * Общий конструктор фильтра `time_entries` с 4-уровневой RLS, календарными
 * датами `@db.Date` в поясе компании и прямыми списаниями без `task_id` (#1201, #1843, #1974).
 */
function buildTimeEntriesWhere(
  mode: 'closed' | 'open',
  taskWhere: Prisma.TaskWhereInput,
  from: Date | null,
  to: Date,
  userId?: string,
  deptUserIds?: readonly string[],
  access?: TimeEntriesAccessScope,
  opts?: { exclusiveEnd?: boolean; taskFiltersActive?: boolean; projectIdFilter?: string },
): Prisma.TimeEntryWhereInput {
  // Принудительный fail-closed при рамке «Только мои данные» и чужом фильтре `userId`,
  // а также при фильтре по проекту, скрытому от текущего пользователя (#1794, #1918).
  if (access?.personalOnly && userId && userId !== access.viewer.id) {
    return { id: { in: [] } };
  }
  if (isHiddenProject(opts?.projectIdFilter, access?.viewer.hiddenProjectIds)) {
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
  const statusCond: Prisma.TimeEntryWhereInput =
    mode === 'closed'
      ? { OR: [{ method: 'manual' }, { endedAt: { not: null } }] }
      : { method: 'timer', endedAt: null };
  const andParts: Prisma.TimeEntryWhereInput[] = [statusCond, entityBranch];
  if (Object.keys(dateFilter).length > 0) andParts.push(dateFilter);
  if (Object.keys(userFilter).length > 0) andParts.push(userFilter);
  if (ownership) andParts.push(ownership);

  return { AND: andParts };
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
  return buildTimeEntriesWhere('closed', taskWhere, from, to, userId, deptUserIds, access, opts);
}

/**
 * Фильтр открытых (идущих и на паузе) таймеров `time_entries` поверх той же
 * 4-уровневой RLS для живого расчёта эффективных минут на чтении (#1974).
 */
export function buildOpenTimeWhere(
  taskWhere: Prisma.TaskWhereInput,
  from: Date | null,
  to: Date,
  userId?: string,
  deptUserIds?: readonly string[],
  access?: TimeEntriesAccessScope,
  opts?: { exclusiveEnd?: boolean; taskFiltersActive?: boolean; projectIdFilter?: string },
): Prisma.TimeEntryWhereInput {
  return buildTimeEntriesWhere('open', taskWhere, from, to, userId, deptUserIds, access, opts);
}

/**
 * Ограничивает плановые задачи в метрике `labor_plan_vs_fact` тем же 4-уровневым
 * контуром, что и фактические списания `time_entries` (#1843, I8):
 * при `personalOnly` — строго исполнитель `viewer.id`, без `task.view_all` —
 * свои/подчинённые задачи или управляемые проекты (ГИП/помощник).
 */
export function buildTaskPlanRlsWhere(
  taskWhere: Prisma.TaskWhereInput,
  access?: TimeEntriesAccessScope,
): Prisma.TaskWhereInput {
  if (!access) return taskWhere;
  if (access.personalOnly) {
    return { AND: [taskWhere, { assigneeId: access.viewer.id }] };
  }
  if (access.viewer.permissions.includes(Permission.TASK_VIEW_ALL)) {
    return taskWhere;
  }
  const allowedUserIds = [access.viewer.id, ...access.viewer.subordinateIds];
  const branches: Prisma.TaskWhereInput[] = [{ assigneeId: { in: allowedUserIds } }];
  if (access.supervisedProjectIds.length > 0) {
    branches.push({ projectId: { in: [...access.supervisedProjectIds] } });
  }
  const ownership = branches.length === 1 ? branches[0]! : { OR: branches };
  return { AND: [taskWhere, ownership] };
}
