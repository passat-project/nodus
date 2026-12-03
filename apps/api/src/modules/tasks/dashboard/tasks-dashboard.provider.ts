import { Inject, Injectable } from '@nestjs/common';
import {
  Permission,
  statesOfPhase,
  type AuthUser,
  type DashboardSourceKind,
  type WidgetQueryBody,
  type WidgetQueryResult,
} from '@nodus/contracts';

import type { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import {
  computeDeltaPercent,
  resolvePeriodBounds,
  resolveWeekBounds,
} from '../../../core/ports/dashboard-period.js';
import type { DashboardSourceProvider } from '../../../core/ports/dashboard-source.port.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import { ViewerResolver, visibleTasksWhere } from '../access/task-visibility.js';
import {
  executeProjectTopMetric,
  executeTaskChartMetric,
} from './tasks-dashboard-charts.provider.js';
import { applyTaskCrossFilters, buildClosedTimeWhere } from './tasks-dashboard-filters.js';
import { executeLaborMetricQuery } from './tasks-dashboard-labor.provider.js';
import { minutesToHours } from './tasks-dashboard-labor.js';

/**
 * BI-провайдер модуля `tasks` (#1201, ADR-0058): задачи, динамика закрытия,
 * трудозатраты, переработки (`8 ч × workRate`), топ проектов по задачам/часам.
 * Видимость: `visibleTasksWhere(viewer, 'all')` + отсечение скрытых типов задач
 * через `ProcessCatalogReader` (C1/В2). Закрытые трудозатраты включают ручные
 * (`method = 'manual'`) и завершённые таймеры (`endedAt != null`), исключая живые таймеры.
 */
@Injectable()
export class TasksDashboardProvider implements DashboardSourceProvider {
  readonly dashboardSourceKind: DashboardSourceKind = 'tasks';

  constructor(
    private readonly prisma: PrismaService,
    private readonly flags: FeatureFlagService,
    private readonly viewerResolver: ViewerResolver,
    @Inject(PROCESS_CATALOG_READER) private readonly catalog: ProcessCatalogReader,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
    @Inject(PROJECT_READER) private readonly projectReader: ProjectReader,
  ) {}

  async isAvailable(): Promise<boolean> {
    return this.flags.isEnabled('tasks');
  }

  /** Единый фильтр видимости задач с учётом закрытых типов (В2/I8). */
  private async visibleWhere(actor: AuthUser): Promise<{
    where: Prisma.TaskWhereInput;
    typeNames: Map<string, string>;
  }> {
    const [viewer, stages] = await Promise.all([
      this.viewerResolver.resolve(actor),
      this.catalog.stagesCatalog({ category: 'task', viewerId: actor.id }),
    ]);
    const typeNames = new Map<string, string>();
    for (const s of stages) typeNames.set(s.typeId, s.typeName);
    const base = visibleTasksWhere(viewer, 'all');
    if (actor.permissions.includes(Permission.WORKFLOW_MANAGE)) {
      return { where: base, typeNames };
    }
    const visibleTypeIds = [...typeNames.keys()];
    const typeGate: Prisma.TaskWhereInput = {
      OR: [
        ...(visibleTypeIds.length > 0 ? [{ typeId: { in: visibleTypeIds } }] : []),
        { creatorId: actor.id },
        { assigneeId: actor.id },
        { participants: { some: { userId: actor.id } } },
      ],
    };
    return { where: { AND: [base, typeGate] }, typeNames };
  }

  async execute(query: WidgetQueryBody, actor: AuthUser): Promise<WidgetQueryResult> {
    const generatedAt = new Date().toISOString();
    if (!(await this.isAvailable())) {
      return { status: 'module_disabled', generatedAt, data: null };
    }
    if (query.kind !== 'kpi' && query.kind !== 'chart' && query.kind !== 'leaderboard') {
      return { status: 'empty', generatedAt, data: null };
    }

    const { where: rbacWhere, typeNames } = await this.visibleWhere(actor);
    const filters = query.filters;
    const deptUserIds =
      filters?.departmentId && this.profiles.findIdsByDepartment
        ? await this.profiles.findIdsByDepartment(
            filters.departmentId === 'no-department' ? null : filters.departmentId,
          )
        : undefined;
    const where = applyTaskCrossFilters(rbacWhere, filters, deptUserIds);
    // Для трудозатрат фильтры `userId` и `departmentId` применяются к автору списания.
    const laborTaskWhere = applyTaskCrossFilters(
      rbacWhere,
      filters ? { ...filters, userId: undefined } : undefined,
    );
    const bounds = filters?.weekStart
      ? resolveWeekBounds(filters.weekStart)
      : resolvePeriodBounds(query.period);

    if (query.kind === 'kpi') {
      return this.executeKpi(
        query.metric,
        where,
        laborTaskWhere,
        filters?.userId,
        deptUserIds,
        bounds,
        generatedAt,
      );
    }

    if (
      query.metric === 'labor_hours_trend' ||
      query.metric === 'labor_by_user' ||
      query.metric === 'overtime_by_user'
    ) {
      return executeLaborMetricQuery(
        this.prisma,
        this.profiles,
        query.metric,
        query.kind,
        query.kind === 'leaderboard' ? query.limit : 10,
        (from, to) => buildClosedTimeWhere(laborTaskWhere, from, to, filters?.userId, deptUserIds),
        bounds,
        generatedAt,
      );
    }

    if (query.metric === 'projects_top_tasks' || query.metric === 'projects_top_hours') {
      if (!(await this.flags.isEnabled('projects'))) {
        return { status: 'module_disabled', generatedAt, data: null };
      }
      return executeProjectTopMetric(
        this.prisma,
        this.projectReader,
        query.metric,
        query.kind,
        query.kind === 'leaderboard' ? query.limit : 10,
        where,
        buildClosedTimeWhere(laborTaskWhere, bounds.from, bounds.to, filters?.userId, deptUserIds),
        actor,
        generatedAt,
      );
    }

    return executeTaskChartMetric(
      this.prisma,
      query.metric,
      query.kind,
      query.kind === 'leaderboard' ? query.limit : 10,
      where,
      typeNames,
      bounds,
      generatedAt,
    );
  }

  private async executeKpi(
    metric: string,
    where: Prisma.TaskWhereInput,
    laborTaskWhere: Prisma.TaskWhereInput,
    userId: string | undefined,
    deptUserIds: readonly string[] | undefined,
    bounds: ReturnType<typeof resolvePeriodBounds>,
    generatedAt: string,
  ): Promise<WidgetQueryResult> {
    if (metric === 'tasks_total') {
      const value = await this.prisma.task.count({ where });
      return {
        status: 'ok',
        generatedAt,
        data: { kind: 'kpi', value, previousValue: null, deltaPercent: null },
      };
    }
    if (metric === 'tasks_active') {
      const value = await this.prisma.task.count({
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
      const value = await this.prisma.task.count({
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
      const current = await this.prisma.task.count({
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
          ? await this.prisma.task.count({
              where: {
                AND: [
                  where,
                  {
                    systemState: 'closed',
                    completedAt: { gte: bounds.prevFrom, lt: bounds.prevTo },
                  },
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
    if (metric === 'labor_hours_total') {
      const agg = await this.prisma.timeEntry.aggregate({
        where: buildClosedTimeWhere(laborTaskWhere, bounds.from, bounds.to, userId, deptUserIds),
        _sum: { minutes: true },
      });
      const current = minutesToHours(agg._sum.minutes ?? 0);
      let previous: number | null = null;
      if (bounds.prevFrom && bounds.prevTo) {
        const prevAgg = await this.prisma.timeEntry.aggregate({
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
    return { status: 'empty', generatedAt, data: null };
  }
}
