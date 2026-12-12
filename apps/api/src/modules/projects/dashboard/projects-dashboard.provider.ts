import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  Permission,
  type AuthUser,
  type BiBuilderEntitySchemaMeta,
  type ChartPoint,
  type DashboardSourceKind,
  type DrilldownQueryBody,
  type DrilldownResponse,
  type LeaderboardRow,
  type WidgetQueryBody,
  type WidgetQueryResult,
} from '@nodus/contracts';

import type { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { computeDeltaPercent, resolvePeriodBounds } from '../../../core/ports/dashboard-period.js';
import type { DashboardSourceProvider } from '../../../core/ports/dashboard-source.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import { FolderIndicatorHydratorService } from '../indicators/folder-indicator-hydrator.service.js';
import { ProjectsRepository } from '../projects.repository.js';
import {
  buildProjectsRbacSql,
  describeProjectsSchemas,
  executeFoldersIssuedRatio,
  executeProjectsBuilder,
  executeProjectsDrilldown,
} from './projects-dashboard-builder.provider.js';

const STATUS_LABELS: Record<string, string> = {
  active: 'В работе',
  completed: 'Завершены',
  archived: 'В архиве',
};

/**
 * BI-провайдер модуля `projects` (#1201, ADR-0058): количество и распределения
 * проектов по статусам, типам и портфелям. Фильтрация видимости идентична
 * `ProjectsQueryService` (открытые ∪ секретные с участием актёра ∪ `project.view_secret`),
 * секретные проекты никогда не утекают в счётчики (I8).
 */
@Injectable()
export class ProjectsDashboardProvider implements DashboardSourceProvider {
  readonly dashboardSourceKind: DashboardSourceKind = 'projects';

  constructor(
    private readonly prisma: PrismaService,
    private readonly flags: FeatureFlagService,
    private readonly projectsRepo: ProjectsRepository,
    @Optional() private readonly indicatorHydrator?: FolderIndicatorHydratorService,
    @Optional()
    @Inject(PROCESS_CATALOG_READER)
    private readonly processCatalog?: ProcessCatalogReader,
  ) {}

  async isAvailable(): Promise<boolean> {
    return this.flags.isEnabled('projects');
  }

  /** Единое условие видимости проектов для актёра. */
  private async visibleWhere(actor: AuthUser): Promise<Prisma.ProjectWhereInput> {
    if (actor.permissions.includes(Permission.PROJECT_VIEW_SECRET)) {
      return {};
    }
    const myIds = await this.projectsRepo.participantProjectIds(actor.id);
    if (myIds.length === 0) return { visibility: 'open' };
    return { OR: [{ visibility: 'open' }, { id: { in: myIds } }] };
  }

  async execute(query: WidgetQueryBody, actor: AuthUser): Promise<WidgetQueryResult> {
    const generatedAt = new Date().toISOString();
    if (!(await this.isAvailable())) {
      return { status: 'module_disabled', generatedAt, data: null };
    }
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

    const visibleWhere = await this.visibleWhere(actor);
    const scopeParts: Prisma.ProjectWhereInput[] = [visibleWhere];
    if (query.filters?.projectId) scopeParts.push({ id: query.filters.projectId });
    if (query.scopeContext?.kind === 'project') {
      scopeParts.push(
        query.scopeContext.projectId ? { id: query.scopeContext.projectId } : { id: { in: [] } },
      );
    } else if (query.scopeContext?.kind === 'portfolio' && query.scopeContext.portfolioId) {
      scopeParts.push({ portfolioId: query.scopeContext.portfolioId });
    }
    const baseWhere: Prisma.ProjectWhereInput =
      scopeParts.length === 1 ? visibleWhere : { AND: scopeParts };
    const bounds = resolvePeriodBounds(query.period, new Date(), query.customRange);

    if (query.kind === 'kpi' && query.metric === 'folders_issued_ratio') {
      const myIds = actor.permissions.includes(Permission.PROJECT_VIEW_SECRET)
        ? []
        : await this.projectsRepo.participantProjectIds(actor.id);
      const rbacSql = buildProjectsRbacSql(actor, myIds, query.scopeContext);
      return executeFoldersIssuedRatio(
        this.prisma,
        rbacSql,
        actor,
        generatedAt,
        this.indicatorHydrator,
        this.processCatalog,
      );
    }

    if (query.kind === 'kpi') {
      if (query.metric === 'projects_total') {
        const value = await this.prisma.project.count({ where: baseWhere });
        return {
          status: 'ok',
          generatedAt,
          data: { kind: 'kpi', value, previousValue: null, deltaPercent: null },
        };
      }
      if (query.metric === 'projects_active') {
        const value = await this.prisma.project.count({
          where: { AND: [baseWhere, { status: 'active' }] },
        });
        return {
          status: 'ok',
          generatedAt,
          data: { kind: 'kpi', value, previousValue: null, deltaPercent: null },
        };
      }
      if (query.metric === 'projects_completed') {
        const current = await this.prisma.project.count({
          where: {
            AND: [
              baseWhere,
              { status: 'completed' },
              ...(bounds.from ? [{ completedAt: { gte: bounds.from, lte: bounds.to } }] : []),
            ],
          },
        });
        const previous =
          bounds.prevFrom && bounds.prevTo
            ? await this.prisma.project.count({
                where: {
                  AND: [
                    baseWhere,
                    {
                      status: 'completed',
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
    }

    if (query.kind === 'chart' && query.metric === 'projects_by_status') {
      const grouped = await this.prisma.project.groupBy({
        by: ['status'],
        where: baseWhere,
        _count: { _all: true },
      });
      if (grouped.length === 0) return { status: 'empty', generatedAt, data: null };
      const points: ChartPoint[] = grouped
        .map((row) => ({
          key: row.status,
          label: STATUS_LABELS[row.status] ?? row.status,
          value: row._count._all,
        }))
        .sort((a, b) => b.value - a.value);
      const total = points.reduce((acc, p) => acc + p.value, 0);
      return { status: 'ok', generatedAt, data: { kind: 'chart', points, total } };
    }

    if (query.metric === 'projects_by_type') {
      return this.groupByType(
        baseWhere,
        query.kind,
        query.kind === 'leaderboard' ? query.limit : 10,
        generatedAt,
      );
    }

    if (query.metric === 'projects_by_portfolio') {
      return this.groupByPortfolio(
        baseWhere,
        query.kind,
        query.kind === 'leaderboard' ? query.limit : 10,
        generatedAt,
      );
    }

    return { status: 'empty', generatedAt, data: null };
  }

  private async groupByType(
    baseWhere: Prisma.ProjectWhereInput,
    kind: 'kpi' | 'chart' | 'leaderboard',
    limit: number,
    generatedAt: string,
  ): Promise<WidgetQueryResult> {
    const grouped = await this.prisma.project.groupBy({
      by: ['typeId'],
      where: baseWhere,
      _count: { _all: true },
    });
    if (grouped.length === 0) return { status: 'empty', generatedAt, data: null };
    const typeIds = grouped.map((r) => r.typeId).filter((id): id is string => id !== null);
    const types =
      typeIds.length > 0
        ? await this.prisma.projectType.findMany({
            where: { id: { in: typeIds } },
            select: { id: true, name: true },
          })
        : [];
    const nameMap = new Map(types.map((t) => [t.id, t.name]));
    return this.formatGrouped(
      grouped.map((r) => ({
        id: r.typeId ?? 'no-type',
        label: r.typeId ? (nameMap.get(r.typeId) ?? 'Тип проекта') : 'Без типа',
        value: r._count._all,
      })),
      kind,
      limit,
      generatedAt,
    );
  }

  private async groupByPortfolio(
    baseWhere: Prisma.ProjectWhereInput,
    kind: 'kpi' | 'chart' | 'leaderboard',
    limit: number,
    generatedAt: string,
  ): Promise<WidgetQueryResult> {
    const grouped = await this.prisma.project.groupBy({
      by: ['portfolioId'],
      where: baseWhere,
      _count: { _all: true },
    });
    if (grouped.length === 0) return { status: 'empty', generatedAt, data: null };
    const ids = grouped.map((r) => r.portfolioId).filter((id): id is string => id !== null);
    const groups =
      ids.length > 0
        ? await this.prisma.projectGroup.findMany({
            where: { id: { in: ids } },
            select: { id: true, name: true },
          })
        : [];
    const nameMap = new Map(groups.map((g) => [g.id, g.name]));
    return this.formatGrouped(
      grouped.map((r) => ({
        id: r.portfolioId ?? 'no-portfolio',
        label: r.portfolioId ? (nameMap.get(r.portfolioId) ?? 'Портфель') : 'Без портфеля',
        value: r._count._all,
      })),
      kind,
      limit,
      generatedAt,
    );
  }

  private formatGrouped(
    items: { id: string; label: string; value: number }[],
    kind: 'kpi' | 'chart' | 'leaderboard',
    limit: number,
    generatedAt: string,
  ): WidgetQueryResult {
    const sorted = items.sort((a, b) => b.value - a.value).slice(0, limit);
    if (kind === 'leaderboard') {
      const rows: LeaderboardRow[] = sorted.map((item) => ({
        id: item.id,
        label: item.label,
        value: item.value,
        linkTo: '/projects',
      }));
      return { status: 'ok', generatedAt, data: { kind: 'leaderboard', rows } };
    }
    const points: ChartPoint[] = sorted.map((item) => ({
      key: item.id,
      label: item.label,
      value: item.value,
    }));
    const total = sorted.reduce((acc, item) => acc + item.value, 0);
    return { status: 'ok', generatedAt, data: { kind: 'chart', points, total } };
  }

  /** Выполнение No-Code BI-конструктора (`projects` / `folders`) поверх RLS. */
  async executeBuilderQuery(query: WidgetQueryBody, actor: AuthUser): Promise<WidgetQueryResult> {
    if (!(await this.isAvailable())) {
      return { status: 'module_disabled', generatedAt: new Date().toISOString(), data: null };
    }
    const myIds = actor.permissions.includes(Permission.PROJECT_VIEW_SECRET)
      ? []
      : await this.projectsRepo.participantProjectIds(actor.id);
    return executeProjectsBuilder(this.prisma, query, actor, myIds, this.indicatorHydrator);
  }

  /** Drill-down («Показать записи») по проектам строго поверх RLS. */
  async drillDown(body: DrilldownQueryBody, actor: AuthUser): Promise<DrilldownResponse> {
    if (!(await this.isAvailable())) return { title: 'Проекты', items: [], total: 0 };
    const myIds = actor.permissions.includes(Permission.PROJECT_VIEW_SECRET)
      ? []
      : await this.projectsRepo.participantProjectIds(actor.id);
    return executeProjectsDrilldown(this.prisma, body, actor, myIds, this.indicatorHydrator);
  }

  /** Схема сущностей `projects` и `folders` для конструктора. */
  async describeSchema(actor: AuthUser): Promise<BiBuilderEntitySchemaMeta[]> {
    if (!(await this.isAvailable())) return [];
    return describeProjectsSchemas(this.prisma, actor, this.indicatorHydrator);
  }
}
