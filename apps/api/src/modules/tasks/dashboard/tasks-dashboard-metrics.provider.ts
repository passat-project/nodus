import {
  Permission,
  type AuthUser,
  type ChartPoint,
  type DashboardScopeContext,
  type WidgetQueryResult,
} from '@nodus/contracts';

import type { Prisma } from '../../../generated/prisma/client.js';
import type { PrismaService } from '../../../core/database/prisma.service.js';
import { computeDeltaPercent, type PeriodBounds } from '../../../core/ports/dashboard-period.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import type { Viewer } from '../access/task-visibility.js';
import {
  buildClosedTimeWhere,
  buildOpenTimeWhere,
  buildTaskPlanRlsWhere,
  type TimeEntriesAccessScope,
} from './tasks-dashboard-filters.js';
import {
  loadOpenTimerRows,
  mergeMinutesByUser,
  sumClosedAndOpenMinutes,
} from './tasks-dashboard-live-time.provider.js';

/** Разрешает `scopeContext` (`project` / `portfolio`) в ограничение по `projectId[]` строго поверх RLS. */
export async function resolveScopeProjectIds(
  scopeContext: DashboardScopeContext | undefined,
  actor: AuthUser,
  projectReader: ProjectReader,
): Promise<string[] | null> {
  if (!scopeContext || scopeContext.kind === 'company' || scopeContext.kind === 'personal') {
    return null;
  }
  if (scopeContext.kind === 'project') {
    if (!scopeContext.projectId) return [];
    const refs = await projectReader.refsFor(actor, [scopeContext.projectId]);
    return refs.map((r) => r.id);
  }
  if (scopeContext.kind === 'portfolio') {
    // Fail-closed: без `portfolioId` или реализации порта портфеля возвращаем пустую область.
    if (!scopeContext.portfolioId || !projectReader.visibleProjectIdsInPortfolio) return [];
    return projectReader.visibleProjectIdsInPortfolio(actor, scopeContext.portfolioId);
  }
  return null;
}

/**
 * Определяет проекты, в которых актор является руководителем или помощником (ГИП) либо
 * обладает `project.manage`, одним батчевым запросом `rolesIn` без N+1 (#1843).
 */
export async function resolveSupervisedProjectIds(
  actor: AuthUser,
  viewer: Viewer,
  projectReader: ProjectReader,
): Promise<string[]> {
  if (actor.permissions.includes(Permission.TASK_VIEW_ALL)) return [];
  if (actor.permissions.includes(Permission.PROJECT_MANAGE)) return [...viewer.visibleProjectIds];
  if (viewer.visibleProjectIds.length === 0 || typeof projectReader.rolesIn !== 'function') {
    return [];
  }
  const rolesByProject = await projectReader.rolesIn(actor.id, viewer.visibleProjectIds);
  const out: string[] = [];
  for (const [pid, roles] of Object.entries(rolesByProject)) {
    if (roles.includes('manager') || roles.includes('assistant')) out.push(pid);
  }
  return out;
}

/**
 * Расширенные BI-метрики задач и трудозатрат (#1466):
 * - `labor_hours_total` (KPI со сравнением к прошлому периоду);
 * - `tasks_plan_hours_total` (план часов по задачам);
 * - `labor_plan_vs_fact` (план vs факт по исполнителям);
 * - `department_load_vs_norm` (факт vs норма часов по отделам).
 */
export async function computeLaborHoursKpi(params: {
  prisma: PrismaService;
  laborTaskWhere: Prisma.TaskWhereInput;
  bounds: PeriodBounds;
  userId?: string;
  deptUserIds?: readonly string[];
  timeAccess?: TimeEntriesAccessScope;
  timeFilterOpts?: { taskFiltersActive?: boolean; projectIdFilter?: string };
  generatedAt: string;
}): Promise<WidgetQueryResult> {
  const {
    prisma,
    laborTaskWhere,
    bounds,
    userId,
    deptUserIds,
    timeAccess,
    timeFilterOpts,
    generatedAt,
  } = params;
  const sumPeriod = (
    from: Date | null,
    to: Date,
    opts: Parameters<typeof buildClosedTimeWhere>[6] = timeFilterOpts,
  ) =>
    sumClosedAndOpenMinutes(
      prisma,
      buildClosedTimeWhere(laborTaskWhere, from, to, userId, deptUserIds, timeAccess, opts),
      buildOpenTimeWhere(laborTaskWhere, from, to, userId, deptUserIds, timeAccess, opts),
    );
  const current = Math.round(await sumPeriod(bounds.from, bounds.to));
  let previous: number | null = null;
  if (bounds.prevFrom && bounds.prevTo) {
    previous = Math.round(
      await sumPeriod(bounds.prevFrom, bounds.prevTo, { ...timeFilterOpts, exclusiveEnd: true }),
    );
  }
  return {
    status: 'ok',
    generatedAt,
    data: {
      kind: 'kpi',
      value: current,
      valueFormat: 'duration_minutes',
      previousValue: previous,
      deltaPercent: computeDeltaPercent(current, previous),
    },
  };
}

/** KPI «Завершённые задачи» за период со сравнением к предыдущему окну (#1201). */
export async function computeTasksCompletedKpi(params: {
  prisma: PrismaService;
  where: Prisma.TaskWhereInput;
  bounds: PeriodBounds;
  generatedAt: string;
}): Promise<WidgetQueryResult> {
  const { prisma, where, bounds, generatedAt } = params;
  const current = await prisma.task.count({
    where: {
      AND: [
        where,
        { systemState: 'closed' },
        ...(bounds.from ? [{ completedAt: { gte: bounds.from, lte: bounds.to } }] : []),
      ],
    },
  });
  const previous =
    bounds.prevFrom && bounds.prevTo
      ? await prisma.task.count({
          where: {
            AND: [
              where,
              { systemState: 'closed', completedAt: { gte: bounds.prevFrom, lt: bounds.prevTo } },
            ],
          },
        })
      : null;
  return {
    status: 'ok',
    generatedAt,
    data: {
      kind: 'kpi',
      value: current,
      previousValue: previous,
      deltaPercent: computeDeltaPercent(current, previous),
    },
  };
}

/** Выполняет новые корпоративные метрики `tasks_plan_hours_total`, `labor_plan_vs_fact`, `department_load_vs_norm`. */
export async function executeTasksExtendedMetric(params: {
  prisma: PrismaService;
  profiles: UserProfileReader;
  metric: string;
  taskWhere: Prisma.TaskWhereInput;
  timeWhere: Prisma.TimeEntryWhereInput;
  openTimeWhere?: Prisma.TimeEntryWhereInput;
  timeAccess?: TimeEntriesAccessScope;
  bounds: PeriodBounds;
  generatedAt: string;
}): Promise<WidgetQueryResult | null> {
  const { prisma, metric, taskWhere, timeWhere, openTimeWhere, timeAccess, bounds, generatedAt } =
    params;

  if (metric === 'tasks_plan_hours_total') {
    const agg = await prisma.task.aggregate({
      where: taskWhere,
      _sum: { plannedMinutes: true },
    });
    return {
      status: 'ok',
      generatedAt,
      data: {
        kind: 'kpi',
        value: Math.round(agg._sum.plannedMinutes ?? 0),
        valueFormat: 'duration_minutes',
        previousValue: null,
        deltaPercent: null,
      },
    };
  }

  if (metric === 'labor_plan_vs_fact') {
    // Факт считается строго из `time_entries` (включая живые таймеры, #1974) поверх 4-уровневой RLS, план — по тому же контуру (#1843, I8).
    const planWhere = buildTaskPlanRlsWhere(taskWhere, timeAccess);
    const [planGrouped, factGrouped, liveRows] = await Promise.all([
      prisma.task.groupBy({
        by: ['assigneeId'],
        where: { AND: [planWhere, { plannedMinutes: { gt: 0 } }] },
        _sum: { plannedMinutes: true },
      }),
      prisma.timeEntry.groupBy({
        by: ['userId'],
        where: timeWhere,
        _sum: { minutes: true },
      }),
      loadOpenTimerRows(prisma, openTimeWhere),
    ]);
    const factByUser = mergeMinutesByUser(
      factGrouped.map((g) => ({ userId: g.userId, minutes: g._sum.minutes ?? 0 })),
      liveRows,
    );
    const merged = new Map<string, { plan: number; fact: number }>();
    for (const g of planGrouped) {
      merged.set(g.assigneeId, { plan: g._sum.plannedMinutes ?? 0, fact: 0 });
    }
    for (const [uid, mins] of factByUser.entries()) {
      const cur = merged.get(uid) ?? { plan: 0, fact: 0 };
      cur.fact += mins;
      merged.set(uid, cur);
    }
    if (merged.size === 0) return { status: 'empty', generatedAt, data: null };
    const sorted = [...merged.entries()]
      .sort((a, b) => b[1].fact + b[1].plan - (a[1].fact + a[1].plan))
      .slice(0, 8);
    const refs = await params.profiles.findRefs(sorted.map(([id]) => id));
    const nameMap = new Map(refs.map((r) => [r.id, r.displayName]));
    const categories = sorted.map(([id]) => nameMap.get(id) ?? 'Сотрудник');
    const planValues = sorted.map(([, v]) => Math.round(v.plan));
    const factValues = sorted.map(([, v]) => Math.round(v.fact));
    const points: ChartPoint[] = categories.map((label, i) => ({
      key: sorted[i]![0],
      label,
      value: factValues[i]!,
    }));
    return {
      status: 'ok',
      generatedAt,
      data: {
        kind: 'chart',
        valueFormat: 'duration_minutes',
        points,
        categories,
        series: [
          { key: 'plan', label: 'План', values: planValues, valueFormat: 'duration_minutes' },
          { key: 'fact', label: 'Факт', values: factValues, valueFormat: 'duration_minutes' },
        ],
      },
    };
  }

  if (metric === 'department_load_vs_norm') {
    const [entries, liveRows] = await Promise.all([
      prisma.timeEntry.groupBy({
        by: ['userId'],
        where: timeWhere,
        _sum: { minutes: true },
      }),
      loadOpenTimerRows(prisma, openTimeWhere),
    ]);
    const minutesByUser = mergeMinutesByUser(
      entries.map((e) => ({ userId: e.userId, minutes: e._sum.minutes ?? 0 })),
      liveRows,
    );
    if (minutesByUser.size === 0) return { status: 'empty', generatedAt, data: null };
    const userIds = [...minutesByUser.keys()];
    const users = await prisma.user.findMany({
      where: { id: { in: userIds } },
      select: { id: true, workRate: true, department: { select: { id: true, name: true } } },
    });
    const workDays = Math.max(1, Math.round(((bounds.days ?? 30) * 5) / 7));
    const deptMap = new Map<string, { name: string; fact: number; norm: number }>();
    for (const u of users) {
      const deptId = u.department?.id ?? 'no-department';
      const deptName = u.department?.name ?? 'Без подразделения';
      const curr = deptMap.get(deptId) ?? { name: deptName, fact: 0, norm: 0 };
      curr.fact += minutesByUser.get(u.id) ?? 0;
      curr.norm += Math.round(workDays * 480 * Number(u.workRate ?? 1));
      deptMap.set(deptId, curr);
    }
    const sorted = [...deptMap.entries()].sort((a, b) => b[1].fact - a[1].fact).slice(0, 8);
    const categories = sorted.map(([, v]) => v.name);
    const points: ChartPoint[] = sorted.map(([id, v]) => ({
      key: id,
      label: v.name,
      value: Math.round(v.fact),
    }));
    return {
      status: 'ok',
      generatedAt,
      data: {
        kind: 'chart',
        valueFormat: 'duration_minutes',
        points,
        categories,
        series: [
          {
            key: 'fact',
            label: 'Факт',
            values: sorted.map(([, v]) => Math.round(v.fact)),
            valueFormat: 'duration_minutes',
          },
          {
            key: 'norm',
            label: 'Норма',
            values: sorted.map(([, v]) => Math.round(v.norm)),
            valueFormat: 'duration_minutes',
          },
        ],
      },
    };
  }

  return null;
}
