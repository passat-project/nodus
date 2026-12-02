import { Inject, Injectable } from '@nestjs/common';
import {
  Permission,
  type AuthUser,
  type DashboardSourceKind,
  type WidgetQueryBody,
  type WidgetQueryResult,
} from '@nodus/contracts';

import type { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { computeDeltaPercent, resolvePeriodBounds } from '../../../core/ports/dashboard-period.js';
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
import {
  buildLaborByUserResult,
  buildLaborTrendResult,
  buildOvertimeByUserResult,
  minutesToHours,
} from './tasks-dashboard-labor.js';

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

  /** Фильтр закрытых записей `time_entries` (ручные + остановленные таймеры). */
  private closedTimeWhere(
    taskWhere: Prisma.TaskWhereInput,
    from: Date | null,
    to: Date,
  ): Prisma.TimeEntryWhereInput {
    return {
      OR: [{ method: 'manual' }, { endedAt: { not: null } }],
      ...(from ? { date: { gte: from, lte: to } } : {}),
      task: taskWhere,
    };
  }

  async execute(query: WidgetQueryBody, actor: AuthUser): Promise<WidgetQueryResult> {
    const generatedAt = new Date().toISOString();
    if (!(await this.isAvailable())) {
      return { status: 'module_disabled', generatedAt, data: null };
    }
    if (query.kind !== 'kpi' && query.kind !== 'chart' && query.kind !== 'leaderboard') {
      return { status: 'empty', generatedAt, data: null };
    }

    const { where, typeNames } = await this.visibleWhere(actor);
    const bounds = resolvePeriodBounds(query.period);

    if (query.kind === 'kpi') {
      return this.executeKpi(query.metric, where, bounds, generatedAt);
    }

    // Метрики трудозатрат и переработок
    if (
      query.metric === 'labor_hours_trend' ||
      query.metric === 'labor_by_user' ||
      query.metric === 'overtime_by_user'
    ) {
      return this.executeLaborMetric(
        query.metric,
        query.kind,
        query.kind === 'leaderboard' ? query.limit : 10,
        where,
        bounds,
        generatedAt,
      );
    }

    // Топ проектов по задачам и часам (агрегация на стороне tasks, гидратация через PROJECT_READER)
    if (query.metric === 'projects_top_tasks' || query.metric === 'projects_top_hours') {
      return executeProjectTopMetric(
        this.prisma,
        this.projectReader,
        query.metric,
        query.kind,
        query.kind === 'leaderboard' ? query.limit : 10,
        where,
        this.closedTimeWhere(where, bounds.from, bounds.to),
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
        where: { AND: [where, { systemState: { in: ['backlog', 'active', 'done'] } }] },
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
          AND: [where, { systemState: { notIn: ['done', 'closed'] }, deadline: { lt: bounds.to } }],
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
        where: this.closedTimeWhere(where, bounds.from, bounds.to),
        _sum: { minutes: true },
      });
      const current = minutesToHours(agg._sum.minutes ?? 0);
      let previous: number | null = null;
      if (bounds.prevFrom && bounds.prevTo) {
        const prevAgg = await this.prisma.timeEntry.aggregate({
          where: this.closedTimeWhere(where, bounds.prevFrom, bounds.prevTo),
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

  private async executeLaborMetric(
    metric: 'labor_hours_trend' | 'labor_by_user' | 'overtime_by_user',
    kind: 'chart' | 'leaderboard',
    limit: number,
    where: Prisma.TaskWhereInput,
    bounds: ReturnType<typeof resolvePeriodBounds>,
    generatedAt: string,
  ): Promise<WidgetQueryResult> {
    const entries = await this.prisma.timeEntry.findMany({
      where: this.closedTimeWhere(where, bounds.from, bounds.to),
      select: { userId: true, projectId: true, minutes: true, date: true },
    });
    if (metric === 'labor_hours_trend') {
      return buildLaborTrendResult(entries, generatedAt);
    }
    const userIds = [...new Set(entries.map((e) => e.userId))];
    const [refs, workRates] = await Promise.all([
      this.profiles.findRefs(userIds),
      metric === 'overtime_by_user'
        ? (this.profiles.findWorkRates?.(userIds) ?? Promise.resolve(new Map<string, number>()))
        : Promise.resolve(new Map<string, number>()),
    ]);
    const refMap = new Map(refs.map((r) => [r.id, r]));
    if (metric === 'overtime_by_user') {
      return buildOvertimeByUserResult(entries, workRates, refMap, kind, limit, generatedAt);
    }
    return buildLaborByUserResult(entries, refMap, kind, limit, generatedAt);
  }
}
