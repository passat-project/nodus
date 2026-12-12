import type {
  AuthUser,
  ChartPoint,
  DashboardScopeContext,
  WidgetQueryResult,
} from '@nodus/contracts';

import type { Prisma } from '../../../generated/prisma/client.js';
import type { PrismaService } from '../../../core/database/prisma.service.js';
import { computeDeltaPercent, type PeriodBounds } from '../../../core/ports/dashboard-period.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import { buildClosedTimeWhere } from './tasks-dashboard-filters.js';
import { minutesToHours } from './tasks-dashboard-labor.js';

/** Разрешает `scopeContext` (`project` / `portfolio`) в ограничение по `projectId[]` строго поверх RLS. */
export async function resolveScopeProjectIds(
  scopeContext: DashboardScopeContext | undefined,
  actor: AuthUser,
  projectReader: ProjectReader,
): Promise<string[] | null> {
  if (!scopeContext || scopeContext.kind === 'company') return null;
  if (scopeContext.kind === 'project') {
    if (!scopeContext.projectId) return [];
    const refs = await projectReader.refsFor(actor, [scopeContext.projectId]);
    return refs.map((r) => r.id);
  }
  if (scopeContext.kind === 'portfolio' && scopeContext.portfolioId) {
    if (projectReader.visibleProjectIdsInPortfolio) {
      return projectReader.visibleProjectIdsInPortfolio(actor, scopeContext.portfolioId);
    }
    return null;
  }
  return null;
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
  generatedAt: string;
}): Promise<WidgetQueryResult> {
  const { prisma, laborTaskWhere, bounds, userId, deptUserIds, generatedAt } = params;
  const agg = await prisma.timeEntry.aggregate({
    where: buildClosedTimeWhere(laborTaskWhere, bounds.from, bounds.to, userId, deptUserIds),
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
  bounds: PeriodBounds;
  generatedAt: string;
}): Promise<WidgetQueryResult | null> {
  const { prisma, metric, taskWhere, timeWhere, bounds, generatedAt } = params;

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
    const tasks = await prisma.task.findMany({
      where: {
        AND: [taskWhere, { OR: [{ plannedMinutes: { gt: 0 } }, { spentMinutes: { gt: 0 } }] }],
      },
      select: { assigneeId: true, plannedMinutes: true, spentMinutes: true },
      take: 2000,
    });
    if (tasks.length === 0) return { status: 'empty', generatedAt, data: null };
    const byUser = new Map<string, { plan: number; fact: number }>();
    for (const t of tasks) {
      const curr = byUser.get(t.assigneeId) ?? { plan: 0, fact: 0 };
      curr.plan += t.plannedMinutes ?? 0;
      curr.fact += t.spentMinutes ?? 0;
      byUser.set(t.assigneeId, curr);
    }
    const sorted = [...byUser.entries()]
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
