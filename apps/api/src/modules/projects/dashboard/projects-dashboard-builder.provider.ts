import {
  Permission,
  type AuthUser,
  type BiBuilderEntitySchemaMeta,
  type DashboardScopeContext,
  type DrilldownQueryBody,
  type DrilldownResponse,
  type WidgetQueryBody,
  type WidgetQueryResult,
} from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import type { PrismaService } from '../../../core/database/prisma.service.js';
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

/** Загружает кастомные поля проектов/папок для `cf.*` в BI-конструкторе. */
async function loadProjectCfDefs(prisma: PrismaService): Promise<Map<string, BiCfDef>> {
  const rows = await prisma.fieldDefinition.findMany({
    select: { id: true, name: true, type: true },
    take: 200,
  });
  return new Map(
    rows.map((r) => [r.id, { id: r.id, name: r.name, type: r.type as BiCfDef['type'] }]),
  );
}

/** SQL-спецификация сущности `projects`. */
export function buildProjectsSqlSpec(cfDefs: ReadonlyMap<string, BiCfDef>): BiEntitySqlSpec {
  return {
    entity: 'projects',
    label: 'Проекты',
    fromSql: Prisma.sql`
      "projects" p
      LEFT JOIN "project_types" pt ON pt."id" = p."type_id"
      LEFT JOIN "project_groups" pg ON pg."id" = p."portfolio_id"
      LEFT JOIN "users" u_mgr ON u_mgr."id" = p."manager_id"
    `,
    idExpr: Prisma.sql`p."id"`,
    titleExpr: Prisma.sql`p."name"`,
    subtitleExpr: Prisma.sql`COALESCE(pt."name", '')`,
    dateExpr: Prisma.sql`p."created_at"`,
    drilldownEntityKind: 'project',
    columns: {
      name: {
        key: 'name',
        label: 'Название',
        type: 'text',
        expr: Prisma.sql`p."name"`,
        groupable: false,
        aggregatable: false,
      },
      status: {
        key: 'status',
        label: 'Статус',
        type: 'enum',
        expr: Prisma.sql`p."status"`,
        groupable: true,
        aggregatable: false,
      },
      typeId: {
        key: 'typeId',
        label: 'Тип проекта',
        type: 'enum',
        expr: Prisma.sql`p."type_id"`,
        labelExpr: Prisma.sql`COALESCE(pt."name", 'Без типа')`,
        groupable: true,
        aggregatable: false,
      },
      portfolioId: {
        key: 'portfolioId',
        label: 'Портфель',
        type: 'enum',
        expr: Prisma.sql`p."portfolio_id"`,
        labelExpr: Prisma.sql`COALESCE(pg."name", 'Без портфеля')`,
        groupable: true,
        aggregatable: false,
      },
      managerId: {
        key: 'managerId',
        label: 'Руководитель (ГИП)',
        type: 'user',
        expr: Prisma.sql`p."manager_id"`,
        labelExpr: Prisma.sql`COALESCE(u_mgr."display_name", 'Не назначен')`,
        groupable: true,
        aggregatable: false,
      },
      createdAt: {
        key: 'createdAt',
        label: 'Дата создания',
        type: 'date',
        expr: Prisma.sql`p."created_at"`,
        groupable: true,
        aggregatable: false,
      },
    },
    cfColumn: Prisma.sql`p."custom_fields"`,
    cfDefs,
  };
}

/** SQL-спецификация сущности `folders` (узлы структуры проекта с показателями `ind.*`). */
export function buildFoldersSqlSpec(cfDefs: ReadonlyMap<string, BiCfDef>): BiEntitySqlSpec {
  return {
    entity: 'folders',
    label: 'Папки и комплекты',
    fromSql: Prisma.sql`
      "project_nodes" n
      INNER JOIN "projects" p ON p."id" = n."project_id"
      LEFT JOIN "node_kinds" nk ON nk."id" = n."kind_id"
    `,
    idExpr: Prisma.sql`n."id"`,
    titleExpr: Prisma.sql`n."name"`,
    subtitleExpr: Prisma.sql`COALESCE(p."name", '')`,
    dateExpr: Prisma.sql`n."created_at"`,
    drilldownEntityKind: 'project',
    columns: {
      name: {
        key: 'name',
        label: 'Название папки',
        type: 'text',
        expr: Prisma.sql`n."name"`,
        groupable: false,
        aggregatable: false,
      },
      kindId: {
        key: 'kindId',
        label: 'Вид папки',
        type: 'enum',
        expr: Prisma.sql`n."kind_id"`,
        labelExpr: Prisma.sql`COALESCE(nk."name", 'Папка')`,
        groupable: true,
        aggregatable: false,
      },
      projectId: {
        key: 'projectId',
        label: 'Проект',
        type: 'project',
        expr: Prisma.sql`n."project_id"`,
        labelExpr: Prisma.sql`p."name"`,
        groupable: true,
        aggregatable: false,
      },
      createdAt: {
        key: 'createdAt',
        label: 'Дата создания',
        type: 'date',
        expr: Prisma.sql`n."created_at"`,
        groupable: true,
        aggregatable: false,
      },
    },
    cfColumn: Prisma.sql`n."custom_fields"`,
    cfDefs,
    indicatorColumn: Prisma.sql`n."indicator_values"`,
  };
}

/** Строит SQL-предикат видимости проектов (алиас `p`) с учётом секретных проектов и `scopeContext`. */
export function buildProjectsRbacSql(
  actor: AuthUser,
  participantProjectIds: readonly string[],
  scopeContext?: DashboardScopeContext,
): Prisma.Sql[] {
  const parts: Prisma.Sql[] = [];
  if (!actor.permissions.includes(Permission.PROJECT_VIEW_SECRET)) {
    if (participantProjectIds.length === 0) {
      parts.push(Prisma.sql`p."visibility" = 'open'`);
    } else {
      parts.push(
        Prisma.sql`(p."visibility" = 'open' OR p."id" = ANY(${[...participantProjectIds]}::uuid[]))`,
      );
    }
  }
  if (scopeContext?.kind === 'project') {
    if (scopeContext.projectId) {
      parts.push(Prisma.sql`p."id" = ${scopeContext.projectId}::uuid`);
    } else {
      parts.push(Prisma.sql`false`);
    }
  } else if (scopeContext?.kind === 'portfolio' && scopeContext.portfolioId) {
    parts.push(Prisma.sql`p."portfolio_id" = ${scopeContext.portfolioId}::uuid`);
  }
  return parts;
}

/** Метрика `folders_issued_ratio`: доля папок проекта, у которых в показателях есть выданный результат. */
export async function executeFoldersIssuedRatio(
  prisma: PrismaService,
  rbacSql: readonly Prisma.Sql[],
  generatedAt: string,
): Promise<WidgetQueryResult> {
  const where = rbacSql.length > 0 ? Prisma.join(rbacSql, ' AND ') : Prisma.sql`true`;
  const rows = await prisma.$queryRaw<{ total: number; issued: number }[]>`
    SELECT
      COUNT(n."id")::int AS total,
      COUNT(n."id") FILTER (
        WHERE n."indicator_values"::text ILIKE '%"issued"%'
           OR EXISTS (
             SELECT 1 FROM "tasks" t
             WHERE t."node_id" = n."id" AND t."deleted_at" IS NULL AND t."result_issued_at" IS NOT NULL
           )
      )::int AS issued
    FROM "project_nodes" n
    INNER JOIN "projects" p ON p."id" = n."project_id"
    WHERE ${where}
  `;
  const total = rows[0]?.total ?? 0;
  const issued = rows[0]?.issued ?? 0;
  const value = total > 0 ? Math.round((issued / total) * 1000) / 10 : 0;
  return {
    status: 'ok',
    generatedAt,
    data: {
      kind: 'kpi',
      value,
      unit: '%',
      previousValue: null,
      deltaPercent: null,
      hint: total > 0 ? `Выдано ${issued} из ${total}` : undefined,
    },
  };
}

/** Выполняет No-Code BI-конструктор для `projects` и `folders`. */
export async function executeProjectsBuilder(
  prisma: PrismaService,
  query: WidgetQueryBody,
  actor: AuthUser,
  participantProjectIds: readonly string[],
): Promise<WidgetQueryResult> {
  const cfDefs = await loadProjectCfDefs(prisma);
  const bq =
    query.kind === 'pivot' || query.kind === 'table'
      ? query.builderQuery
      : 'builderQuery' in query
        ? query.builderQuery
        : undefined;
  const scopeContext = 'scopeContext' in query ? query.scopeContext : undefined;
  const period = 'period' in query ? query.period : 'all';
  const customRange = 'customRange' in query ? query.customRange : undefined;
  const bounds = resolvePeriodBounds(period, new Date(), customRange);
  const rbacSql = buildProjectsRbacSql(actor, participantProjectIds, scopeContext);
  const spec =
    bq?.entity === 'folders' ? buildFoldersSqlSpec(cfDefs) : buildProjectsSqlSpec(cfDefs);
  return executeBiBuilderQuery(prisma, query, spec, rbacSql, bounds);
}

/** Выполняет Drill-down по проектам и папкам строго поверх RLS актёра. */
export async function executeProjectsDrilldown(
  prisma: PrismaService,
  body: DrilldownQueryBody,
  actor: AuthUser,
  participantProjectIds: readonly string[],
): Promise<DrilldownResponse> {
  const cfDefs = await loadProjectCfDefs(prisma);
  const spec = buildProjectsSqlSpec(cfDefs);
  const scopeContext = 'scopeContext' in body.query ? body.query.scopeContext : undefined;
  const rbacSql = buildProjectsRbacSql(actor, participantProjectIds, scopeContext);
  const extra: Prisma.Sql[] = [];
  if (body.dimension === 'projectStatus' && body.bucketKey) {
    extra.push(Prisma.sql`p."status" = ${body.bucketKey}`);
  } else if (body.dimension === 'projectTypeId' && body.bucketKey) {
    extra.push(Prisma.sql`p."type_id"::text = ${body.bucketKey}`);
  } else if (body.dimension === 'portfolioId' && body.bucketKey) {
    extra.push(Prisma.sql`p."portfolio_id"::text = ${body.bucketKey}`);
  }
  return executeBiDrilldown(prisma, body, spec, rbacSql, null, extra);
}

/** Схемы сущностей `projects` и `folders` для конструктора. */
export async function describeProjectsSchemas(
  prisma: PrismaService,
): Promise<BiBuilderEntitySchemaMeta[]> {
  const cfDefs = await loadProjectCfDefs(prisma);
  return [
    buildBiEntitySchema(buildProjectsSqlSpec(cfDefs)),
    buildBiEntitySchema(buildFoldersSqlSpec(cfDefs)),
  ];
}
