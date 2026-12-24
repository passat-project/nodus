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
  buildTaskPlanRlsWhere,
  type TimeEntriesAccessScope,
} from './tasks-dashboard-filters.js';
import { minutesToHours } from './tasks-dashboard-labor.js';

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
  const agg = await prisma.timeEntry.aggregate({
    where: buildClosedTimeWhere(
      laborTaskWhere,
      bounds.from,
      bounds.to,
      userId,
      deptUserIds,
      timeAccess,
      timeFilterOpts,
    ),
    _sum: { minutes: true },
  });
  const current = minutesToHours(agg._sum.minutes ?? 0);
  let previous: number | null = null;
  if (bounds.prevFrom && bounds.prevTo) {
    const prevAgg = await prisma.timeEntry.aggregate({
      where: buildClosedTimeWhere(
        laborTaskWhere,
        bounds.prevFrom,
        bounds.prevTo,
        userId,
        deptUserIds,
        timeAccess,
        { ...timeFilterOpts, exclusiveEnd: true },
      ),
      _sum: { minutes: true },
    });
    previous = minutesToHours(prevAgg._sum.minutes ?? 0);
  }
  return {
    status: 'ok',
    generatedAt,
    data: {
      kind: 'kpi',
      value: current,
      unit: 'ч',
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
  timeAccess?: TimeEntriesAccessScope;
  bounds: PeriodBounds;
  generatedAt: string;
}): Promise<WidgetQueryResult | null> {
  const { prisma, metric, taskWhere, timeWhere, timeAccess, bounds, generatedAt } = params;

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
        value: minutesToHours(agg._sum.plannedMinutes ?? 0),
        unit: 'ч',
        previousValue: null,
        deltaPercent: null,
      },
    };
  }

  if (metric === 'labor_plan_vs_fact') {
    // Факт считается строго из `time_entries` поверх 4-уровневой RLS, план — по тому же контуру (#1843, I8).
    const planWhere = buildTaskPlanRlsWhere(taskWhere, timeAccess);
    const [planGrouped, factGrouped] = await Promise.all([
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
    ]);
    const merged = new Map<string, { plan: number; fact: number }>();
    for (const g of planGrouped) {
      merged.set(g.assigneeId, { plan: g._sum.plannedMinutes ?? 0, fact: 0 });
    }
    for (const g of factGrouped) {
      const cur = merged.get(g.userId) ?? { plan: 0, fact: 0 };
      cur.fact += g._sum.minutes ?? 0;
      merged.set(g.userId, cur);
    }
    if (merged.size === 0) return { status: 'empty', generatedAt, data: null };
    const sorted = [...merged.entries()]
      .sort((a, b) => b[1].fact + b[1].plan - (a[1].fact + a[1].plan))
      .slice(0, 8);
    const refs = await params.profiles.findRefs(sorted.map(([id]) => id));
    const nameMap = new Map(refs.map((r) => [r.id, r.displayName]));
    const categories = sorted.map(([id]) => nameMap.get(id) ?? 'Сотрудник');
    const planValues = sorted.map(([, v]) => minutesToHours(v.plan));
    const factValues = sorted.map(([, v]) => minutesToHours(v.fact));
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
        unit: 'ч',
        points,
        categories,
        series: [
          { key: 'plan', label: 'План (ч)', values: planValues },
          { key: 'fact', label: 'Факт (ч)', values: factValues },
        ],
      },
    };
  }

  if (metric === 'department_load_vs_norm') {
    const entries = await prisma.timeEntry.groupBy({
      by: ['userId'],
      where: timeWhere,
      _sum: { minutes: true },
    });
    if (entries.length === 0) return { status: 'empty', generatedAt, data: null };
    const userIds = entries.map((e) => e.userId);
    const users = await prisma.user.findMany({
      where: { id: { in: userIds } },
      select: { id: true, workRate: true, department: { select: { id: true, name: true } } },
    });
    const workDays = Math.max(1, Math.round(((bounds.days ?? 30) * 5) / 7));
    const deptMap = new Map<string, { name: string; fact: number; norm: number }>();
    const minutesByUser = new Map(entries.map((e) => [e.userId, e._sum.minutes ?? 0]));
    for (const u of users) {
      const deptId = u.department?.id ?? 'no-department';
      const deptName = u.department?.name ?? 'Без подразделения';
      const curr = deptMap.get(deptId) ?? { name: deptName, fact: 0, norm: 0 };
      curr.fact += minutesToHours(minutesByUser.get(u.id) ?? 0);
      curr.norm += Math.round(workDays * 8 * Number(u.workRate ?? 1));
      deptMap.set(deptId, curr);
    }
    const sorted = [...deptMap.entries()].sort((a, b) => b[1].fact - a[1].fact).slice(0, 8);
    const categories = sorted.map(([, v]) => v.name);
    const points: ChartPoint[] = sorted.map(([id, v]) => ({
      key: id,
      label: v.name,
      value: Math.round(v.fact * 10) / 10,
    }));
    return {
      status: 'ok',
      generatedAt,
      data: {
        kind: 'chart',
        unit: 'ч',
        points,
        categories,
        series: [
          {
            key: 'fact',
            label: 'Факт (ч)',
            values: sorted.map(([, v]) => Math.round(v.fact * 10) / 10),
          },
          { key: 'norm', label: 'Норма (ч)', values: sorted.map(([, v]) => v.norm) },
        ],
      },
    };
  }

  return null;
}
