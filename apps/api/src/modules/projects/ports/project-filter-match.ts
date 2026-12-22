import type { ModuleRef } from '@nestjs/core';
import type { FilterGroup } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { filterTreeSql } from '../../../core/lists/filter-tree-sql.js';
import {
  filterTreeHasField,
  type FilterTreeEvalContext,
} from '../../../core/ports/filter-tree-eval.port.js';
import {
  PROJECT_WORKFLOW_BRIDGE,
  type ProjectWorkflowBridge,
} from '../../workflows/ports/project-workflow-bridge.port.js';
import type { ProjectActor, ProjectViewScope } from './project-reader.port.js';
import {
  collectStageBatchesFromTrees,
  folderFilterSqlSpec,
  hasStageExpander,
  projectFilterSqlSpec,
} from '../project-filter-sql.js';

/**
 * Оценка `settings.filterTree` для ссылочных атрибутов типа `project` и `node` (#1749).
 * Выполняется строго поверх `visibleProjectIds` актёра (I8 — права доступа выше фильтра).
 */

/** Дополнительные опции оценки `filterTree` проектов и папок (секретные проекты и копии стадий). */
export interface ProjectMatchOptions {
  hiddenProjectIds?: readonly string[];
  expandedStages?: ReadonlyMap<string, readonly string[]>;
}

/** Разворачивает ID стадий из `filterTree` с учётом копий маршрутов (`sourceStageId`, #1763). */
export async function expandProjectFilterStages(
  filterTree: FilterGroup | null | undefined,
  workflowBridge: ProjectWorkflowBridge | undefined,
): Promise<Map<string, readonly string[]>> {
  const stageBatches = collectStageBatchesFromTrees([filterTree]);
  if (stageBatches.size === 0 || !hasStageExpander(workflowBridge)) return new Map();
  const entries = await Promise.all(
    [...stageBatches.entries()].map(
      async ([key, ids]) => [key, await workflowBridge.expandStageIdsBySource(ids)] as const,
    ),
  );
  return new Map(entries);
}

/** Лениво резолвит мост маршрутов и параллельно собирает scope видимости + копии стадий (#1749). */
export async function resolveProjectMatchArgs(
  moduleRef: ModuleRef | undefined,
  buildScope: (actor: ProjectActor, tx?: TransactionClient) => Promise<ProjectViewScope>,
  ctx: FilterTreeEvalContext,
): Promise<{ visibleProjectIds: readonly string[]; opts: ProjectMatchOptions }> {
  let bridge: ProjectWorkflowBridge | undefined;
  try {
    bridge = moduleRef?.get(PROJECT_WORKFLOW_BRIDGE, { strict: false });
  } catch {
    bridge = undefined;
  }
  const [scope, expandedStages] = await Promise.all([
    buildScope(ctx.actor, ctx.tx),
    expandProjectFilterStages(ctx.filterTree, bridge),
  ]);
  return {
    visibleProjectIds: scope.visibleProjectIds,
    opts: { hiddenProjectIds: scope.hiddenProjectIds, expandedStages },
  };
}

/** Строит SQL-предикаты для `projects p` поверх видимых актёру проектов. */
function buildProjectMatchParts(
  visibleProjectIds: readonly string[],
  ctx: FilterTreeEvalContext,
  opts?: ProjectMatchOptions,
): Prisma.Sql[] {
  const parts: Prisma.Sql[] = [Prisma.sql`p.id = ANY(${[...visibleProjectIds]}::uuid[])`];
  // По умолчанию в пикере и превью скрыты архивные проекты, пока в `filterTree` нет явного правила по `archived`.
  if (!filterTreeHasField(ctx.filterTree, 'archived')) {
    parts.push(Prisma.sql`p.status <> 'archived'`);
  }
  if (ctx.filterTree) {
    parts.push(
      filterTreeSql(
        ctx.filterTree,
        projectFilterSqlSpec(ctx.defs, opts?.expandedStages, opts?.hiddenProjectIds),
        ctx.resolvedActors,
        ctx.now ?? new Date(),
        { tolerateUnknownCustomFields: true },
      ),
    );
  }
  return parts;
}

/** Количество видимых актёру проектов, подходящих под `filterTree`. */
export async function countMatchingProjects(
  prisma: Pick<TransactionClient, '$queryRaw'>,
  visibleProjectIds: readonly string[],
  ctx: FilterTreeEvalContext,
  opts?: ProjectMatchOptions,
): Promise<number> {
  if (visibleProjectIds.length === 0) return 0;
  const db = ctx.tx ?? prisma;
  const where = Prisma.join(buildProjectMatchParts(visibleProjectIds, ctx, opts), ' AND ');
  const rows = await db.$queryRaw<{ count: number }[]>(
    Prisma.sql`SELECT COUNT(*)::int AS count FROM projects p WHERE ${where}`,
  );
  return Number(rows[0]?.count ?? 0);
}

/** Подмножество переданных `ids` (видимых проектов), удовлетворяющих `filterTree`. */
export async function filterMatchingProjectIds(
  prisma: Pick<TransactionClient, '$queryRaw'>,
  visibleProjectIds: readonly string[],
  ids: readonly string[],
  ctx: FilterTreeEvalContext & { filterTree: FilterGroup },
  opts?: ProjectMatchOptions,
): Promise<ReadonlySet<string>> {
  if (ids.length === 0 || visibleProjectIds.length === 0) return new Set();
  const db = ctx.tx ?? prisma;
  const parts = [
    Prisma.sql`p.id = ANY(${[...new Set(ids)]}::uuid[])`,
    ...buildProjectMatchParts(visibleProjectIds, ctx, opts),
  ];
  const where = Prisma.join(parts, ' AND ');
  const rows = await db.$queryRaw<{ id: string }[]>(
    Prisma.sql`SELECT p.id FROM projects p WHERE ${where}`,
  );
  return new Set(rows.map((r) => r.id));
}

/** Строит SQL-предикаты для `project_nodes n` поверх видимых актёру проектов. */
function buildNodeMatchParts(
  visibleProjectIds: readonly string[],
  ctx: FilterTreeEvalContext,
  opts?: Pick<ProjectMatchOptions, 'hiddenProjectIds'>,
): Prisma.Sql[] {
  const parts: Prisma.Sql[] = [Prisma.sql`n.project_id = ANY(${[...visibleProjectIds]}::uuid[])`];
  if (ctx.filterTree) {
    parts.push(
      filterTreeSql(
        ctx.filterTree,
        folderFilterSqlSpec(ctx.defs, undefined, undefined, opts?.hiddenProjectIds),
        ctx.resolvedActors,
        ctx.now ?? new Date(),
        { tolerateUnknownCustomFields: true },
      ),
    );
  }
  return parts;
}

/** Количество видимых актёру папок проектов, подходящих под `filterTree`. */
export async function countMatchingNodes(
  prisma: Pick<TransactionClient, '$queryRaw'>,
  visibleProjectIds: readonly string[],
  ctx: FilterTreeEvalContext,
  opts?: Pick<ProjectMatchOptions, 'hiddenProjectIds'>,
): Promise<number> {
  if (visibleProjectIds.length === 0) return 0;
  const db = ctx.tx ?? prisma;
  const where = Prisma.join(buildNodeMatchParts(visibleProjectIds, ctx, opts), ' AND ');
  const rows = await db.$queryRaw<{ count: number }[]>(
    Prisma.sql`SELECT COUNT(*)::int AS count FROM project_nodes n WHERE ${where}`,
  );
  return Number(rows[0]?.count ?? 0);
}

/** Подмножество переданных `ids` (видимых папок), удовлетворяющих `filterTree`. */
export async function filterMatchingNodeIds(
  prisma: Pick<TransactionClient, '$queryRaw'>,
  visibleProjectIds: readonly string[],
  ids: readonly string[],
  ctx: FilterTreeEvalContext & { filterTree: FilterGroup },
  opts?: Pick<ProjectMatchOptions, 'hiddenProjectIds'>,
): Promise<ReadonlySet<string>> {
  if (ids.length === 0 || visibleProjectIds.length === 0) return new Set();
  const db = ctx.tx ?? prisma;
  const parts = [
    Prisma.sql`n.id = ANY(${[...new Set(ids)]}::uuid[])`,
    ...buildNodeMatchParts(visibleProjectIds, ctx, opts),
  ];
  const where = Prisma.join(parts, ' AND ');
  const rows = await db.$queryRaw<{ id: string }[]>(
    Prisma.sql`SELECT n.id FROM project_nodes n WHERE ${where}`,
  );
  return new Set(rows.map((r) => r.id));
}
