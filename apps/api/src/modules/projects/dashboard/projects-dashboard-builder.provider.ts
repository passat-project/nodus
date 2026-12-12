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
import { buildBiEntitySchema } from '../../../core/lists/bi-query-sql.js';
import { resolvePeriodBounds } from '../../../core/ports/dashboard-period.js';
import {
  buildFoldersSqlSpec,
  buildProjectsSqlSpec,
  loadProjectAndFolderMeta,
} from './projects-dashboard-specs.provider.js';

export { buildFoldersSqlSpec, buildProjectsSqlSpec } from './projects-dashboard-specs.provider.js';

/** Строит SQL-предикат видимости проектов (алиас `p`) с учётом секретных проектов и `scopeContext`. */
export function buildProjectsRbacSql(
  actor: AuthUser,
  participantProjectIds: readonly string[],
  scopeContext?: DashboardScopeContext,
): Prisma.Sql[] {
  const parts: Prisma.Sql[] = [];
  if (!actor.permissions.includes(Permission.PROJECT_VIEW_SECRET)) {
    parts.push(
      participantProjectIds.length === 0
        ? Prisma.sql`p."visibility" = 'open'`
        : Prisma.sql`(p."visibility" = 'open' OR p."id" = ANY(${[...participantProjectIds]}::uuid[]))`,
    );
  }
  if (scopeContext?.kind === 'project') {
    parts.push(
      scopeContext.projectId
        ? Prisma.sql`p."id" = ${scopeContext.projectId}::uuid`
        : Prisma.sql`false`,
    );
  } else if (scopeContext?.kind === 'portfolio' && scopeContext.portfolioId) {
    parts.push(Prisma.sql`p."portfolio_id" = ${scopeContext.portfolioId}::uuid`);
  }
  return parts;
}

/** Метрика `folders_issued_ratio`: доля папок с выданным результатом (без утечки конфиденциальных задач, I8). */
export async function executeFoldersIssuedRatio(
  prisma: PrismaService,
  rbacSql: readonly Prisma.Sql[],
  actorId: string,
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
             WHERE t."node_id" = n."id"
               AND t."deleted_at" IS NULL
               AND t."result_issued_at" IS NOT NULL
               AND (
                 t."confidential" = false
                 OR t."creator_id" = ${actorId}::uuid
                 OR t."assignee_id" = ${actorId}::uuid
                 OR EXISTS (
                   SELECT 1 FROM "task_participants" tp
                   WHERE tp."task_id" = t."id" AND tp."user_id" = ${actorId}::uuid
                 )
               )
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
  const { cfDefs, indicatorDefs, ancestorDefs } = await loadProjectAndFolderMeta(prisma);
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
    bq?.entity === 'folders'
      ? buildFoldersSqlSpec(cfDefs, indicatorDefs, ancestorDefs)
      : buildProjectsSqlSpec(cfDefs);
  return executeBiBuilderQuery(prisma, query, spec, rbacSql, bounds);
}

/** Выполняет Drill-down по проектам и папкам строго поверх RLS актёра. */
export async function executeProjectsDrilldown(
  prisma: PrismaService,
  body: DrilldownQueryBody,
  actor: AuthUser,
  participantProjectIds: readonly string[],
): Promise<DrilldownResponse> {
  const { cfDefs, indicatorDefs, ancestorDefs } = await loadProjectAndFolderMeta(prisma);
  const bq =
    body.query.kind === 'pivot' || body.query.kind === 'table'
      ? body.query.builderQuery
      : 'builderQuery' in body.query
        ? body.query.builderQuery
        : undefined;
  const spec =
    bq?.entity === 'folders'
      ? buildFoldersSqlSpec(cfDefs, indicatorDefs, ancestorDefs)
      : buildProjectsSqlSpec(cfDefs);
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

/** Схемы сущностей `projects` и `folders` (с `cf.*`, `ind.*`, `ancestor.*`) для конструктора. */
export async function describeProjectsSchemas(
  prisma: PrismaService,
): Promise<BiBuilderEntitySchemaMeta[]> {
  const { cfDefs, indicatorDefs, ancestorDefs } = await loadProjectAndFolderMeta(prisma);
  return [
    buildBiEntitySchema(buildProjectsSqlSpec(cfDefs)),
    buildBiEntitySchema(buildFoldersSqlSpec(cfDefs, indicatorDefs, ancestorDefs)),
  ];
}
