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
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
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
 * строго в рамках включённого фичефлага (I10) и реестров, видимых актёру (`RegistriesService.list`, I8).
 */
@Injectable()
export class RegistriesDashboardProvider implements DashboardSourceProvider {
  readonly dashboardSourceKind: DashboardSourceKind = 'registries';

  constructor(
    private readonly prisma: PrismaService,
    private readonly registries: RegistriesService,
    private readonly access: RegistryAccessService,
    @Optional() @Inject(PROJECT_READER) private readonly projectReader?: ProjectReader,
    @Optional() private readonly flags?: FeatureFlagService,
  ) {}

  async isAvailable(): Promise<boolean> {
    if (!this.flags) return false;
    return this.flags.isEnabled('registries');
  }

  private async visibleRegistries(actor: AuthUser): Promise<{ id: string; name: string }[]> {
    const list = await this.registries.list(actor, { includeArchived: false });
    return list.map((r) => ({ id: r.id, name: r.name }));
  }

  private async buildSpec(actor: AuthUser): Promise<{
    spec: BiEntitySqlSpec;
    visibleIds: string[];
    cfDefsByRegistry: Map<string, Map<string, BiCfDef>>;
  }> {
    const visible = await this.visibleRegistries(actor);
    const visibleIds = visible.map((v) => v.id);
    const cfDefs = new Map<string, BiCfDef>();
    const cfDefsByRegistry = new Map<string, Map<string, BiCfDef>>();
    if (visibleIds.length > 0) {
      // Загружаем только определения, привязанные к видимым реестрам, с полными settings и порядком.
      const bindings = await this.prisma.fieldBinding.findMany({
        where: { targetKind: 'registry_kind', targetId: { in: visibleIds } },
        select: {
          targetId: true,
          definition: { select: { id: true, name: true, type: true, settings: true } },
        },
        orderBy: [{ definition: { sortOrder: 'asc' } }, { definitionId: 'asc' }],
      });
      for (const b of bindings) {
        const def: BiCfDef = {
          id: b.definition.id,
          name: b.definition.name,
          type: b.definition.type as BiCfDef['type'],
          settings: (b.definition.settings ?? {}) as Record<string, unknown>,
        };
        if (!cfDefs.has(def.id)) cfDefs.set(def.id, def);
        let regMap = cfDefsByRegistry.get(b.targetId);
        if (!regMap) {
          regMap = new Map();
          cfDefsByRegistry.set(b.targetId, regMap);
        }
        regMap.set(def.id, def);
      }
    }
    const spec: BiEntitySqlSpec = {
      entity: 'registry_rows',
      label: 'Строки реестра',
      fromSql: Prisma.sql`
        "registry_rows" rr
        INNER JOIN "registries" r ON r."id" = rr."registry_id"
        LEFT JOIN "users" u ON u."id" = rr."created_by"
        LEFT JOIN "projects" p ON p."id" = rr."project_id"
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
          labelExpr: Prisma.sql`COALESCE(p."name", 'Проект')`,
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
    return { spec, visibleIds, cfDefsByRegistry };
  }

  private async buildRbacSql(
    visibleIds: readonly string[],
    actor: AuthUser,
    query: WidgetQueryBody,
  ): Promise<{ parts: Prisma.Sql[]; hiddenProjectIds: string[] }> {
    if (visibleIds.length === 0) return { parts: [Prisma.sql`false`], hiddenProjectIds: [] };
    const bq =
      query.kind === 'pivot' || query.kind === 'table'
        ? query.builderQuery
        : 'builderQuery' in query
          ? query.builderQuery
          : undefined;
    if (bq?.registryId && !visibleIds.includes(bq.registryId)) {
      return { parts: [Prisma.sql`false`], hiddenProjectIds: [] };
    }

    const targetRegIds = bq?.registryId ? [bq.registryId] : [...visibleIds];
    const parts: Prisma.Sql[] = [
      Prisma.sql`r."archived_at" IS NULL`,
      Prisma.sql`rr."registry_id" = ANY(${targetRegIds}::uuid[])`,
    ];

    // Батчевый контекстный RLS строк реестра (1 запрос видимости проектов + 1 SQL контекстов).
    const vis = await this.access.resolveVisibilityFilterMany(actor, targetRegIds, { fresh: true });
    const hiddenProjects = [...vis.hiddenProjectIds];
    const hiddenTasks = [...vis.hiddenTaskIds];
    const hiddenLetters = [...(vis.hiddenLetterIds ?? [])];
    const hiddenNodes = [...(vis.hiddenNodeIds ?? [])];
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
    if (scope && (scope.kind === 'project' || scope.kind === 'portfolio')) {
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
    if (!(await this.isAvailable())) {
      return { status: 'module_disabled', generatedAt: new Date().toISOString(), data: null };
    }
    const { spec, visibleIds } = await this.buildSpec(actor);
    if (visibleIds.length === 0) {
      return { status: 'no_access', generatedAt: new Date().toISOString(), data: null };
    }
    const { parts: rbacSql, hiddenProjectIds } = await this.buildRbacSql(visibleIds, actor, query);
    const scopedSpec: BiEntitySqlSpec = { ...spec, hiddenProjectIds };
    const period = 'period' in query ? query.period : '30d';
    const customRange = 'customRange' in query ? query.customRange : undefined;
    const bounds = resolvePeriodBounds(period, new Date(), customRange);
    return executeBiBuilderQuery(this.prisma, query, scopedSpec, rbacSql, bounds);
  }

  async drillDown(body: DrilldownQueryBody, actor: AuthUser): Promise<DrilldownResponse> {
    if (!(await this.isAvailable())) return { title: 'Строки реестра', items: [], total: 0 };
    const { spec, visibleIds } = await this.buildSpec(actor);
    if (visibleIds.length === 0) return { title: 'Строки реестра', items: [], total: 0 };
    const { parts: rbacSql, hiddenProjectIds } = await this.buildRbacSql(
      visibleIds,
      actor,
      body.query,
    );
    const scopedSpec: BiEntitySqlSpec = { ...spec, hiddenProjectIds };
    const period = 'period' in body.query ? body.query.period : '30d';
    const customRange = 'customRange' in body.query ? body.query.customRange : undefined;
    const bounds = resolvePeriodBounds(period, new Date(), customRange);
    return executeBiDrilldown(this.prisma, body, scopedSpec, rbacSql, bounds);
  }

  async describeSchema(actor: AuthUser): Promise<BiBuilderEntitySchemaMeta[]> {
    if (!(await this.isAvailable())) return [];
    const { spec, visibleIds } = await this.buildSpec(actor);
    if (visibleIds.length === 0) return [];
    return [buildBiEntitySchema({ ...spec, hiddenProjectIds: [] })];
  }

  async describeRegistries(actor: AuthUser): Promise<BiBuilderRegistryOption[]> {
    if (!(await this.isAvailable())) return [];
    const { spec, visibleIds, cfDefsByRegistry } = await this.buildSpec(actor);
    if (visibleIds.length === 0) return [];
    return (spec.registries ?? []).map((reg) => {
      const regSchema = buildBiEntitySchema({
        ...spec,
        cfDefs: cfDefsByRegistry.get(reg.id) ?? new Map(),
        hiddenProjectIds: [],
      });
      return {
        id: reg.id,
        name: reg.name,
        fields: regSchema.fields,
      };
    });
  }
}
