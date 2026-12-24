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
import { buildBiEntitySchema, runWithBiTimeout } from '../../../core/lists/bi-query-sql.js';
import { resolvePeriodBounds } from '../../../core/ports/dashboard-period.js';
import type { ProcessCatalogReader } from '../../workflows/ports/process-catalog-reader.port.js';
import type { FolderIndicatorHydratorService } from '../indicators/folder-indicator-hydrator.service.js';
import {
  buildFoldersSqlSpec,
  buildProjectsSqlSpec,
  loadProjectAndFolderMeta,
  queryUsesAncestor,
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
  } else if (scopeContext?.kind === 'portfolio') {
    parts.push(
      scopeContext.portfolioId
        ? Prisma.sql`p."portfolio_id" = ${scopeContext.portfolioId}::uuid`
        : Prisma.sql`false`,
    );
  }
  return parts;
}

/**
 * Метрика `folders_issued_ratio`: доля папок с выданным результатом (I8):
 * проверяет ТОЛЬКО разрешённые актёру показатели `indicator_values` (`resultIssued === true`)
 * и fail-closed исключает непубличные типы задач (`nonPublicTaskTypeIds`) и конфиденциальные задачи.
 */
export async function executeFoldersIssuedRatio(
  prisma: PrismaService,
  rbacSql: readonly Prisma.Sql[],
  actor: AuthUser,
  generatedAt: string,
  hydrator?: FolderIndicatorHydratorService,
  processCatalog?: ProcessCatalogReader,
): Promise<WidgetQueryResult> {
  const [{ indicatorDefs }, nonPublicTypes] = await Promise.all([
    loadProjectAndFolderMeta(prisma, actor, hydrator),
    typeof processCatalog?.nonPublicTaskTypeIds === 'function'
      ? processCatalog.nonPublicTaskTypeIds()
      : Promise.resolve<string[] | null>(null),
  ]);
  const allowedIndIds = [...indicatorDefs.keys()];
  const where = rbacSql.length > 0 ? Prisma.join(rbacSql, ' AND ') : Prisma.sql`true`;

  const indCond =
    allowedIndIds.length > 0
      ? Prisma.sql`EXISTS (
          SELECT 1 FROM jsonb_each(n."indicator_values") kv
          WHERE kv.key = ANY(${allowedIndIds}::text[])
            AND (kv.value ->> 'kind') = 'pointer_task'
            AND (kv.value ->> 'resultIssued')::boolean = true
        )`
      : Prisma.sql`false`;
  // Fail-closed: без каталога процессов ветка задач отключена, чтобы не учитывать закрытые типы.
  const taskTypeCond =
    nonPublicTypes === null
      ? Prisma.sql`AND false`
      : nonPublicTypes.length > 0
        ? Prisma.sql`AND NOT (t."type_id" = ANY(${nonPublicTypes}::uuid[]))`
        : Prisma.empty;

  const rows = await runWithBiTimeout(
    prisma,
    (tx) =>
      tx.$queryRaw<{ total: number; issued: number }[]>`
      SELECT
        COUNT(n."id")::int AS total,
        COUNT(n."id") FILTER (
          WHERE ${indCond}
             OR EXISTS (
               SELECT 1 FROM "tasks" t
               WHERE t."node_id" = n."id"
                 AND t."deleted_at" IS NULL
                 AND t."result_issued_at" IS NOT NULL
                 ${taskTypeCond}
                 AND (
                   t."confidential" = false
                   OR t."creator_id" = ${actor.id}::uuid
                   OR t."assignee_id" = ${actor.id}::uuid
                   OR EXISTS (
                     SELECT 1 FROM "task_participants" tp
                     WHERE tp."task_id" = t."id" AND tp."user_id" = ${actor.id}::uuid
                   )
                 )
             )
        )::int AS issued
      FROM "project_nodes" n
      INNER JOIN "projects" p ON p."id" = n."project_id"
      WHERE ${where}
    `,
  );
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

/** Загружает ID скрытых секретных проектов актёра для маскировки `cf.*(project)` в BI (I8, #1616). */
async function resolveHiddenProjectIds(
  prisma: PrismaService,
  actor: AuthUser,
  participantProjectIds: readonly string[],
): Promise<string[]> {
  if (actor.permissions.includes(Permission.PROJECT_VIEW_SECRET)) return [];
  const rows = await prisma.project.findMany({
    select: { id: true },
    where: {
      visibility: 'secret',
      ...(participantProjectIds.length > 0 ? { id: { notIn: [...participantProjectIds] } } : {}),
    },
    take: 5000,
  });
  return rows.map((r) => r.id);
}

/** Выполняет No-Code BI-конструктор для `projects` и `folders` строго с разрешёнными показателями `actor`. */
export async function executeProjectsBuilder(
  prisma: PrismaService,
  query: WidgetQueryBody,
  actor: AuthUser,
  participantProjectIds: readonly string[],
  hydrator?: FolderIndicatorHydratorService,
): Promise<WidgetQueryResult> {
  const [{ cfDefs, indicatorDefs, ancestorDefs }, hiddenProjectIds] = await Promise.all([
    loadProjectAndFolderMeta(prisma, actor, hydrator),
    resolveHiddenProjectIds(prisma, actor, participantProjectIds),
  ]);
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
      ? buildFoldersSqlSpec(cfDefs, indicatorDefs, ancestorDefs, {
          includeAncestors: queryUsesAncestor(bq),
          scopeProjectId: scopeContext?.kind === 'project' ? scopeContext.projectId : undefined,
          hiddenProjectIds,
        })
      : buildProjectsSqlSpec(cfDefs, hiddenProjectIds);
  return executeBiBuilderQuery(prisma, query, spec, rbacSql, bounds);
}

/** Выполняет Drill-down по проектам и папкам строго поверх RLS актёра. */
export async function executeProjectsDrilldown(
  prisma: PrismaService,
  body: DrilldownQueryBody,
  actor: AuthUser,
  participantProjectIds: readonly string[],
  hydrator?: FolderIndicatorHydratorService,
): Promise<DrilldownResponse> {
  const [{ cfDefs, indicatorDefs, ancestorDefs }, hiddenProjectIds] = await Promise.all([
    loadProjectAndFolderMeta(prisma, actor, hydrator),
    resolveHiddenProjectIds(prisma, actor, participantProjectIds),
  ]);
  const bq =
    body.query.kind === 'pivot' || body.query.kind === 'table'
      ? body.query.builderQuery
      : 'builderQuery' in body.query
        ? body.query.builderQuery
        : undefined;
  const scopeContext = 'scopeContext' in body.query ? body.query.scopeContext : undefined;
  const period = 'period' in body.query ? body.query.period : 'all';
  const customRange = 'customRange' in body.query ? body.query.customRange : undefined;
  const bounds = resolvePeriodBounds(period, new Date(), customRange);
  const spec =
    bq?.entity === 'folders'
      ? buildFoldersSqlSpec(cfDefs, indicatorDefs, ancestorDefs, {
          includeAncestors: queryUsesAncestor(bq),
          scopeProjectId: scopeContext?.kind === 'project' ? scopeContext.projectId : undefined,
          hiddenProjectIds,
        })
      : buildProjectsSqlSpec(cfDefs, hiddenProjectIds);
  const rbacSql = buildProjectsRbacSql(actor, participantProjectIds, scopeContext);
  const extra: Prisma.Sql[] = [];
  if (body.dimension === 'projectStatus' && body.bucketKey) {
    extra.push(Prisma.sql`p."status" = ${body.bucketKey}`);
  } else if (body.dimension === 'projectTypeId' && body.bucketKey) {
    extra.push(
      body.bucketKey === 'no-type'
        ? Prisma.sql`p."type_id" IS NULL`
        : Prisma.sql`p."type_id"::text = ${body.bucketKey}`,
    );
  } else if (body.dimension === 'portfolioId' && body.bucketKey) {
    extra.push(
      body.bucketKey === 'no-portfolio'
        ? Prisma.sql`p."portfolio_id" IS NULL`
        : Prisma.sql`p."portfolio_id"::text = ${body.bucketKey}`,
    );
  }
  return executeBiDrilldown(prisma, body, spec, rbacSql, bounds, extra);
}

/** Схемы сущностей `projects` и `folders` (с `cf.*`, видимыми `ind.*` и `ancestor.*`) для конструктора. */
export async function describeProjectsSchemas(
  prisma: PrismaService,
  actor?: AuthUser,
  hydrator?: FolderIndicatorHydratorService,
): Promise<BiBuilderEntitySchemaMeta[]> {
  const { cfDefs, indicatorDefs, ancestorDefs } = await loadProjectAndFolderMeta(
    prisma,
    actor,
    hydrator,
  );
  return [
    buildBiEntitySchema(buildProjectsSqlSpec(cfDefs, [])),
    buildBiEntitySchema(
      buildFoldersSqlSpec(cfDefs, indicatorDefs, ancestorDefs, { hiddenProjectIds: [] }),
    ),
  ];
}
