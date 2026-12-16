import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  type AuthUser,
  type BiBuilderEntitySchemaMeta,
  type BiBuilderRegistryOption,
  type DashboardSourceKind,
  type DrilldownQueryBody,
  type DrilldownResponse,
  type WidgetQueryBody,
  type WidgetQueryResult,
} from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import {
  executeBiBuilderQuery,
  executeBiDrilldown,
} from '../../../core/lists/bi-query-executor.js';
import {
  buildBiEntitySchema,
  type BiCfDef,
  type BiEntitySqlSpec,
} from '../../../core/lists/bi-query-sql.js';
import { resolvePeriodBounds } from '../../../core/ports/dashboard-period.js';
import type { DashboardSourceProvider } from '../../../core/ports/dashboard-source.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { RegistriesService } from '../registries.service.js';
import { RegistryAccessService } from '../registry-access.service.js';

/**
 * BI-провайдер модуля `registries` (#1466, ADR-0058):
 * агрегации, Pivot, мини-таблицы и Drill-down по строкам операционных реестров (`registry_rows`)
 * строго в рамках реестров, видимых актёру (`RegistriesService.list`, I8).
 */
@Injectable()
export class RegistriesDashboardProvider implements DashboardSourceProvider {
  readonly dashboardSourceKind: DashboardSourceKind = 'registries';

  constructor(
    private readonly prisma: PrismaService,
    private readonly registries: RegistriesService,
    private readonly access: RegistryAccessService,
    @Optional() @Inject(PROJECT_READER) private readonly projectReader?: ProjectReader,
  ) {}

  async isAvailable(): Promise<boolean> {
    return true;
  }

  private async visibleRegistries(actor: AuthUser): Promise<{ id: string; name: string }[]> {
    const list = await this.registries.list(actor, { includeArchived: false });
    return list.map((r) => ({ id: r.id, name: r.name }));
  }

  private async buildSpec(actor: AuthUser): Promise<{
    spec: BiEntitySqlSpec;
    visibleIds: string[];
  }> {
    const [visible, defs] = await Promise.all([
      this.visibleRegistries(actor),
      this.prisma.fieldDefinition.findMany({
        select: { id: true, name: true, type: true },
        take: 250,
      }),
    ]);
    const cfDefs = new Map<string, BiCfDef>(
      defs.map((d) => [d.id, { id: d.id, name: d.name, type: d.type as BiCfDef['type'] }]),
    );
    const spec: BiEntitySqlSpec = {
      entity: 'registry_rows',
      label: 'Строки реестра',
      fromSql: Prisma.sql`
        "registry_rows" rr
        INNER JOIN "registries" r ON r."id" = rr."registry_id"
        LEFT JOIN "users" u ON u."id" = rr."created_by"
      `,
      idExpr: Prisma.sql`rr."id"`,
      titleExpr: Prisma.sql`r."name"`,
      subtitleExpr: Prisma.sql`COALESCE(u."display_name", '')`,
      dateExpr: Prisma.sql`rr."created_at"`,
      drilldownEntityKind: 'registry_row',
      columns: {
        registryId: {
          key: 'registryId',
          label: 'Реестр',
          type: 'enum',
          expr: Prisma.sql`rr."registry_id"`,
          labelExpr: Prisma.sql`r."name"`,
          groupable: true,
          aggregatable: false,
        },
        createdBy: {
          key: 'createdBy',
          label: 'Создал',
          type: 'user',
          expr: Prisma.sql`rr."created_by"`,
          labelExpr: Prisma.sql`COALESCE(u."display_name", 'Сотрудник')`,
          groupable: true,
          aggregatable: false,
        },
        projectId: {
          key: 'projectId',
          label: 'Проект',
          type: 'project',
          expr: Prisma.sql`rr."project_id"`,
          groupable: true,
          aggregatable: false,
        },
        createdAt: {
          key: 'createdAt',
          label: 'Дата создания',
          type: 'date',
          expr: Prisma.sql`rr."created_at"`,
          groupable: true,
          aggregatable: false,
        },
      },
      cfColumn: Prisma.sql`rr."custom_fields"`,
      cfDefs,
      registries: visible,
    };
    return { spec, visibleIds: visible.map((v) => v.id) };
  }

  private async buildRbacSql(
    visibleIds: readonly string[],
    actor: AuthUser,
    query: WidgetQueryBody,
  ): Promise<{ parts: Prisma.Sql[]; hiddenProjectIds?: string[] }> {
    if (visibleIds.length === 0) return { parts: [Prisma.sql`false`] };
    const bq =
      query.kind === 'pivot' || query.kind === 'table'
        ? query.builderQuery
        : 'builderQuery' in query
          ? query.builderQuery
          : undefined;
    if (bq?.registryId && !visibleIds.includes(bq.registryId)) {
      return { parts: [Prisma.sql`false`] };
    }

    // Единое множество реестров для SQL-фильтра и контекстного RLS (I8):
    // для сводки без registryId ограничиваем и выборку, и проверку первыми 20 видимыми
    // реестрами, чтобы ни одна строка из 21..N не прошла без контекстной фильтрации.
    const targetRegIds = bq?.registryId ? [bq.registryId] : visibleIds.slice(0, 20);
    const parts: Prisma.Sql[] = [
      Prisma.sql`r."archived_at" IS NULL`,
      Prisma.sql`rr."registry_id" = ANY(${targetRegIds}::uuid[])`,
    ];

    // Контекстный RLS строк реестра (секретные проекты, скрытые задачи/письма/папки, I8):
    // проверяем батчами по 5 с fresh: true против stale-кэша видимости после отзыва прав.
    const visFilters = [];
    for (let i = 0; i < targetRegIds.length; i += 5) {
      const batch = targetRegIds.slice(i, i + 5);
      const res = await Promise.all(
        batch.map((registryId) =>
          this.access.resolveVisibilityFilter(actor, { registryId, fresh: true }),
        ),
      );
      visFilters.push(...res);
    }
    const hiddenProjects = [...new Set(visFilters.flatMap((f) => f.hiddenProjectIds))];
    const hiddenTasks = [...new Set(visFilters.flatMap((f) => f.hiddenTaskIds))];
    const hiddenLetters = [...new Set(visFilters.flatMap((f) => f.hiddenLetterIds ?? []))];
    const hiddenNodes = [...new Set(visFilters.flatMap((f) => f.hiddenNodeIds ?? []))];
    if (hiddenProjects.length > 0) {
      parts.push(
        Prisma.sql`(rr."project_id" IS NULL OR NOT (rr."project_id" = ANY(${hiddenProjects}::uuid[])))`,
      );
    }
    if (hiddenTasks.length > 0) {
      parts.push(
        Prisma.sql`(rr."task_id" IS NULL OR NOT (rr."task_id" = ANY(${hiddenTasks}::uuid[])))`,
      );
    }
    if (hiddenLetters.length > 0) {
      parts.push(
        Prisma.sql`(rr."letter_id" IS NULL OR NOT (rr."letter_id" = ANY(${hiddenLetters}::uuid[])))`,
      );
    }
    if (hiddenNodes.length > 0) {
      parts.push(
        Prisma.sql`(rr."node_id" IS NULL OR NOT (rr."node_id" = ANY(${hiddenNodes}::uuid[])))`,
      );
    }

    const scope = 'scopeContext' in query ? query.scopeContext : undefined;
    if (scope && scope.kind !== 'company') {
      if (!this.projectReader)
        return { parts: [Prisma.sql`false`], hiddenProjectIds: hiddenProjects };
      if (scope.kind === 'project') {
        const refs = scope.projectId
          ? await this.projectReader.refsFor(actor, [scope.projectId])
          : [];
        if (refs.length === 0)
          return { parts: [Prisma.sql`false`], hiddenProjectIds: hiddenProjects };
        parts.push(Prisma.sql`rr."project_id" = ${refs[0]!.id}::uuid`);
      } else if (scope.kind === 'portfolio') {
        if (!scope.portfolioId || !this.projectReader.visibleProjectIdsInPortfolio) {
          return { parts: [Prisma.sql`false`], hiddenProjectIds: hiddenProjects };
        }
        const ids = await this.projectReader.visibleProjectIdsInPortfolio(actor, scope.portfolioId);
        if (ids.length === 0)
          return { parts: [Prisma.sql`false`], hiddenProjectIds: hiddenProjects };
        parts.push(Prisma.sql`rr."project_id" = ANY(${ids}::uuid[])`);
      }
    }
    return { parts, hiddenProjectIds: hiddenProjects };
  }

  async execute(query: WidgetQueryBody, actor: AuthUser): Promise<WidgetQueryResult> {
    return this.executeBuilderQuery(query, actor);
  }

  async executeBuilderQuery(query: WidgetQueryBody, actor: AuthUser): Promise<WidgetQueryResult> {
    const { spec, visibleIds } = await this.buildSpec(actor);
    if (visibleIds.length === 0) {
      return { status: 'no_access', generatedAt: new Date().toISOString(), data: null };
    }
    const { parts: rbacSql, hiddenProjectIds } = await this.buildRbacSql(visibleIds, actor, query);
    const scopedSpec: BiEntitySqlSpec =
      hiddenProjectIds !== undefined ? { ...spec, hiddenProjectIds } : spec;
    const period = 'period' in query ? query.period : '30d';
    const customRange = 'customRange' in query ? query.customRange : undefined;
    const bounds = resolvePeriodBounds(period, new Date(), customRange);
    return executeBiBuilderQuery(this.prisma, query, scopedSpec, rbacSql, bounds);
  }

  async drillDown(body: DrilldownQueryBody, actor: AuthUser): Promise<DrilldownResponse> {
    const { spec, visibleIds } = await this.buildSpec(actor);
    if (visibleIds.length === 0) return { title: 'Строки реестра', items: [], total: 0 };
    const { parts: rbacSql, hiddenProjectIds } = await this.buildRbacSql(
      visibleIds,
      actor,
      body.query,
    );
    const scopedSpec: BiEntitySqlSpec =
      hiddenProjectIds !== undefined ? { ...spec, hiddenProjectIds } : spec;
    return executeBiDrilldown(this.prisma, body, scopedSpec, rbacSql, null);
  }

  async describeSchema(actor: AuthUser): Promise<BiBuilderEntitySchemaMeta[]> {
    const { spec, visibleIds } = await this.buildSpec(actor);
    if (visibleIds.length === 0) return [];
    return [buildBiEntitySchema({ ...spec, hiddenProjectIds: [] })];
  }

  async describeRegistries(actor: AuthUser): Promise<BiBuilderRegistryOption[]> {
    const { spec, visibleIds } = await this.buildSpec(actor);
    if (visibleIds.length === 0) return [];
    const schema = buildBiEntitySchema({ ...spec, hiddenProjectIds: [] });
    return (spec.registries ?? []).map((reg) => ({
      id: reg.id,
      name: reg.name,
      fields: schema.fields,
    }));
  }
}
