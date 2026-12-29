import { Inject, Injectable } from '@nestjs/common';
import {
  Permission,
  type AuthUser,
  type BiBuilderEntitySchemaMeta,
  type DashboardSourceKind,
  type DrilldownQueryBody,
  type DrilldownResponse,
  type WidgetQueryBody,
  type WidgetQueryResult,
} from '@nodus/contracts';

import type { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { resolvePeriodBounds, resolveWeekBounds } from '../../../core/ports/dashboard-period.js';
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
import { ViewerResolver, visibleTasksWhere, type Viewer } from '../access/task-visibility.js';
import {
  describeTasksSchemas,
  executeTasksBuilder,
  executeTasksDrilldown,
} from './tasks-dashboard-builder.provider.js';
import { executeTaskKpiMetric } from './tasks-dashboard-kpi.provider.js';
import {
  executeTasksExtendedMetric,
  resolveScopeProjectIds,
  resolveSupervisedProjectIds,
} from './tasks-dashboard-metrics.provider.js';
import {
  executeProjectTopMetric,
  executeTaskChartMetric,
} from './tasks-dashboard-charts.provider.js';
import {
  TIME_ENTRY_METRICS,
  applyTaskCrossFilters,
  buildClosedTimeWhere,
  buildOpenTimeWhere,
  needsSupervisedProjectsForBuilder,
  needsSupervisedProjectsForDrilldown,
  type TimeEntriesAccessScope,
} from './tasks-dashboard-filters.js';
import { executeLaborMetricQuery } from './tasks-dashboard-labor.provider.js';

/**
 * BI-провайдер модуля `tasks` (#1201, ADR-0058): задачи, динамика закрытия,
 * трудозатраты, переработки (`8 ч × workRate`), топ проектов по задачам/часам.
 * Видимость: `visibleTasksWhere(viewer, 'all')` + отсечение скрытых типов задач
 * через `ProcessCatalogReader` (C1/В2). Трудозатраты включают ручные записи
 * (`method = 'manual'`), завершённые таймеры (`endedAt != null`) и открытые
 * работающие/приостановленные таймеры на чтении (#1974).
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

  /** Единый фильтр видимости задач с учётом закрытых/архивных типов (В2/I8, W3-29) и личной рамки `scope`. */
  private async visibleWhere(
    actor: AuthUser,
    scope: 'mine' | 'all' = 'all',
  ): Promise<{
    where: Prisma.TaskWhereInput;
    allWhere: Prisma.TaskWhereInput;
    viewer: Viewer;
    visibleTypeIds: string[] | null;
    typeNames: Map<string, string>;
  }> {
    const canManageWorkflows = actor.permissions.includes(Permission.WORKFLOW_MANAGE);
    const [viewer, stages, archivedTypeIds] = await Promise.all([
      this.viewerResolver.resolve(actor),
      this.catalog.stagesCatalog({ category: 'task', viewerId: actor.id }),
      !canManageWorkflows && this.catalog.archivedVisibleTaskTypeIds
        ? this.catalog.archivedVisibleTaskTypeIds(actor.id)
        : Promise.resolve<string[]>([]),
    ]);
    const typeNames = new Map<string, string>();
    for (const s of stages) typeNames.set(s.typeId, s.typeName);
    if (archivedTypeIds.length > 0 && typeof this.catalog.typeRefs === 'function') {
      const archivedRefs = await this.catalog.typeRefs(archivedTypeIds);
      for (const ref of archivedRefs) {
        if (!typeNames.has(ref.id)) typeNames.set(ref.id, ref.name);
      }
    }
    const base = visibleTasksWhere(viewer, scope);
    const allBase = scope === 'all' ? base : visibleTasksWhere(viewer, 'all');
    if (canManageWorkflows) {
      return { where: base, allWhere: allBase, viewer, visibleTypeIds: null, typeNames };
    }
    const visibleTypeIds = [...new Set([...typeNames.keys(), ...archivedTypeIds])];
    const typeGate: Prisma.TaskWhereInput = {
      OR: [
        ...(visibleTypeIds.length > 0 ? [{ typeId: { in: visibleTypeIds } }] : []),
        { creatorId: actor.id },
        { assigneeId: actor.id },
        { participants: { some: { userId: actor.id } } },
      ],
    };
    const gatedAll: Prisma.TaskWhereInput = { AND: [allBase, typeGate] };
    const gated: Prisma.TaskWhereInput = scope === 'all' ? gatedAll : { AND: [base, typeGate] };
    return { where: gated, allWhere: gatedAll, viewer, visibleTypeIds, typeNames };
  }

  async execute(query: WidgetQueryBody, actor: AuthUser): Promise<WidgetQueryResult> {
    const generatedAt = new Date().toISOString();
    if (!(await this.isAvailable())) return { status: 'module_disabled', generatedAt, data: null };
    if (
      query.kind === 'pivot' ||
      query.kind === 'table' ||
      ('builderQuery' in query && query.builderQuery)
    ) {
      return this.executeBuilderQuery(query, actor);
    }
    if (query.kind !== 'kpi' && query.kind !== 'chart' && query.kind !== 'leaderboard') {
      return { status: 'empty', generatedAt, data: null };
    }

    const personalOnly = query.scopeContext?.kind === 'personal';
    const {
      where: baseRbacWhere,
      allWhere: allRbacWhere,
      viewer,
      typeNames,
    } = await this.visibleWhere(actor, personalOnly ? 'mine' : 'all');
    const needSupervised = !personalOnly && TIME_ENTRY_METRICS.has(query.metric);
    const [scopeProjectIds, supervisedProjectIds] = await Promise.all([
      resolveScopeProjectIds(query.scopeContext, actor, this.projectReader),
      needSupervised
        ? resolveSupervisedProjectIds(actor, viewer, this.projectReader)
        : Promise.resolve<string[]>([]),
    ]);
    const rbacWhere: Prisma.TaskWhereInput =
      scopeProjectIds !== null
        ? { AND: [baseRbacWhere, { projectId: { in: scopeProjectIds } }] }
        : baseRbacWhere;
    const laborRbacWhere: Prisma.TaskWhereInput =
      scopeProjectIds !== null
        ? { AND: [allRbacWhere, { projectId: { in: scopeProjectIds } }] }
        : allRbacWhere;
    const filters = query.filters;
    const deptUserIds =
      filters?.departmentId && this.profiles.findIdsByDepartment
        ? await this.profiles.findIdsByDepartment(
            filters.departmentId === 'no-department' ? null : filters.departmentId,
          )
        : undefined;
    const where = applyTaskCrossFilters(rbacWhere, filters, deptUserIds, viewer.hiddenProjectIds);
    // Для трудозатрат фильтры `userId` и `departmentId` применяются к автору списания.
    const laborTaskWhere = applyTaskCrossFilters(
      laborRbacWhere,
      filters ? { ...filters, userId: undefined } : undefined,
      undefined,
      viewer.hiddenProjectIds,
    );
    const timeAccess: TimeEntriesAccessScope = {
      viewer,
      supervisedProjectIds,
      personalOnly,
      scopeProjectIds,
    };
    const timeFilterOpts = {
      taskFiltersActive: Boolean(
        filters?.taskStatus || filters?.taskPriority || filters?.taskTypeId,
      ),
      projectIdFilter: filters?.projectId,
    };
    const makeTimeWhere = (fn: typeof buildClosedTimeWhere) => (from: Date | null, to: Date) =>
      fn(laborTaskWhere, from, to, filters?.userId, deptUserIds, timeAccess, timeFilterOpts);
    const closedTimeFor = makeTimeWhere(buildClosedTimeWhere);
    const openTimeFor = makeTimeWhere(buildOpenTimeWhere);
    const bounds = filters?.weekStart
      ? resolveWeekBounds(filters.weekStart)
      : resolvePeriodBounds(query.period, new Date(), query.customRange);

    const extResult = await executeTasksExtendedMetric({
      prisma: this.prisma,
      profiles: this.profiles,
      metric: query.metric,
      taskWhere: where,
      timeWhere: closedTimeFor(bounds.from, bounds.to),
      openTimeWhere: openTimeFor(bounds.from, bounds.to),
      timeAccess,
      bounds,
      generatedAt,
    });
    if (extResult) return extResult;

    if (query.kind === 'kpi') {
      return executeTaskKpiMetric({
        prisma: this.prisma,
        metric: query.metric,
        where,
        laborTaskWhere,
        userId: filters?.userId,
        deptUserIds,
        timeAccess,
        timeFilterOpts,
        bounds,
        generatedAt,
      });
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
        closedTimeFor,
        bounds,
        generatedAt,
        openTimeFor,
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
        closedTimeFor(bounds.from, bounds.to),
        actor,
        generatedAt,
        openTimeFor(bounds.from, bounds.to),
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

  /** Выполнение No-Code BI-конструктора (`tasks` / `time_entries`) строго поверх RLS актёра. */
  async executeBuilderQuery(query: WidgetQueryBody, actor: AuthUser): Promise<WidgetQueryResult> {
    if (!(await this.isAvailable())) {
      return { status: 'module_disabled', generatedAt: new Date().toISOString(), data: null };
    }
    const { viewer, visibleTypeIds } = await this.visibleWhere(actor);
    const scopeContext = 'scopeContext' in query ? query.scopeContext : undefined;
    const personalOnly = scopeContext?.kind === 'personal';
    const needSupervised = !personalOnly && needsSupervisedProjectsForBuilder(query);
    const [scopeProjectIds, supervisedProjectIds] = await Promise.all([
      resolveScopeProjectIds(scopeContext, actor, this.projectReader),
      needSupervised
        ? resolveSupervisedProjectIds(actor, viewer, this.projectReader)
        : Promise.resolve<string[]>([]),
    ]);
    return executeTasksBuilder(
      this.prisma,
      query,
      viewer,
      visibleTypeIds,
      scopeProjectIds,
      supervisedProjectIds,
      personalOnly,
    );
  }

  /** Drill-down («Показать записи») по задачам и трудозатратам строго поверх RLS актёра. */
  async drillDown(body: DrilldownQueryBody, actor: AuthUser): Promise<DrilldownResponse> {
    if (!(await this.isAvailable())) return { title: 'Задачи', items: [], total: 0 };
    const { viewer, visibleTypeIds } = await this.visibleWhere(actor);
    const scopeContext = 'scopeContext' in body.query ? body.query.scopeContext : undefined;
    const personalOnly = scopeContext?.kind === 'personal';
    const [scopeProjectIds, supervisedProjectIds] = await Promise.all([
      resolveScopeProjectIds(scopeContext, actor, this.projectReader),
      !personalOnly && needsSupervisedProjectsForDrilldown(body.query)
        ? resolveSupervisedProjectIds(actor, viewer, this.projectReader)
        : Promise.resolve<string[]>([]),
    ]);
    return executeTasksDrilldown(
      this.prisma,
      body,
      viewer,
      visibleTypeIds,
      scopeProjectIds,
      supervisedProjectIds,
      personalOnly,
    );
  }

  /** Схема сущностей `tasks` и `time_entries` для BI-конструктора. */
  async describeSchema(): Promise<BiBuilderEntitySchemaMeta[]> {
    if (!(await this.isAvailable())) return [];
    return describeTasksSchemas(this.prisma);
  }
}
