import { statesOfPhase, type WidgetQueryResult } from '@nodus/contracts';

import type { Prisma } from '../../../generated/prisma/client.js';
import type { PrismaService } from '../../../core/database/prisma.service.js';
import type { resolvePeriodBounds } from '../../../core/ports/dashboard-period.js';
import type { TimeEntriesAccessScope } from './tasks-dashboard-filters.js';
import {
  computeLaborHoursKpi,
  computeTasksCompletedKpi,
} from './tasks-dashboard-metrics.provider.js';

/** Вычисляет все готовые KPI-метрики модуля задач (`tasks_*`, `labor_hours_total`, #1201, #1843). */
export async function executeTaskKpiMetric(params: {
  prisma: PrismaService;
  metric: string;
  where: Prisma.TaskWhereInput;
  laborTaskWhere: Prisma.TaskWhereInput;
  userId: string | undefined;
  deptUserIds: readonly string[] | undefined;
  timeAccess: TimeEntriesAccessScope;
  timeFilterOpts: { taskFiltersActive?: boolean; projectIdFilter?: string };
  bounds: ReturnType<typeof resolvePeriodBounds>;
  generatedAt: string;
}): Promise<WidgetQueryResult> {
  const {
    prisma,
    metric,
    where,
    laborTaskWhere,
    userId,
    deptUserIds,
    timeAccess,
    timeFilterOpts,
    bounds,
    generatedAt,
  } = params;

  if (metric === 'tasks_total') {
    const value = await prisma.task.count({ where });
    return {
      status: 'ok',
      generatedAt,
      data: { kind: 'kpi', value, previousValue: null, deltaPercent: null },
    };
  }
  if (metric === 'tasks_active') {
    const value = await prisma.task.count({
      where: {
        AND: [
          where,
          { systemState: { in: [...statesOfPhase('open'), ...statesOfPhase('review')] } },
        ],
      },
    });
    return {
      status: 'ok',
      generatedAt,
      data: { kind: 'kpi', value, previousValue: null, deltaPercent: null },
    };
  }
  if (metric === 'tasks_overdue') {
    const value = await prisma.task.count({
      where: {
        AND: [
          where,
          { systemState: { in: [...statesOfPhase('open')] }, deadline: { lt: bounds.to } },
        ],
      },
    });
    return {
      status: 'ok',
      generatedAt,
      data: { kind: 'kpi', value, previousValue: null, deltaPercent: null },
    };
  }
  if (metric === 'tasks_completed') {
    return computeTasksCompletedKpi({ prisma, where, bounds, generatedAt });
  }
  if (metric === 'labor_hours_total') {
    return computeLaborHoursKpi({
      prisma,
      laborTaskWhere,
      bounds,
      userId,
      deptUserIds,
      timeAccess,
      timeFilterOpts,
      generatedAt,
    });
  }
  return { status: 'empty', generatedAt, data: null };
}
