import type { AuthUser, FilterGroup } from '@nodus/contracts';
import { extractActorTokens } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { filterTreeSql } from '../../../core/lists/filter-tree-sql.js';
import {
  EMPTY_RESOLVED_ACTORS,
  type FilterActorResolver,
} from '../../../core/ports/filter-actor-resolver.port.js';
import type { FilterTreeEvalContext } from '../../../core/ports/filter-tree-eval.port.js';
import type { ListCfDef } from '../../../core/lists/list-ext-sql.js';
import type { RegistriesRepository } from '../registries.repository.js';
import type { RegistryAccessService } from '../registry-access.service.js';
import { buildRegistryRowsWhereSql, registryRowFilterSqlSpec } from '../registry-rows.sql.js';

/** Компилирует `filterTree` из query-параметра lookup-поиска строк реестра (#1749). */
export async function compileRegistryLookupFilter(
  filterTree: FilterGroup | undefined,
  defsById: ReadonlyMap<string, ListCfDef>,
  user: AuthUser,
  actorResolver?: FilterActorResolver,
  hiddenProjectIds: readonly string[] = [],
): Promise<Prisma.Sql | undefined> {
  if (!filterTree) return undefined;
  const tokens = extractActorTokens([filterTree]);
  const resolvedActors =
    tokens.length > 0 && actorResolver
      ? await actorResolver.resolveTokens(user, tokens)
      : EMPTY_RESOLVED_ACTORS;
  return filterTreeSql(
    filterTree,
    registryRowFilterSqlSpec(defsById, hiddenProjectIds),
    resolvedActors,
    new Date(),
    {
      tolerateUnknownCustomFields: true,
    },
  );
}

/**
 * Оценка `settings.filterTree` для ссылочных атрибутов типа `registry_row` (#1749).
 * Выполняется строго поверх прав доступа к реестру и контекстной видимости строк (I8).
 */
export async function buildRegistryMatchWhere(
  registries: RegistriesRepository,
  access: RegistryAccessService,
  ctx: FilterTreeEvalContext,
): Promise<Prisma.Sql | null> {
  const registryId = ctx.registryId;
  if (!registryId) return null;
  const reg = await registries.findById(registryId, ctx.tx);
  if (!reg || reg.archivedAt) return null;
  const accessActor = await access.resolveActor(ctx.actor, ctx.tx);
  const viewer = access.viewerAccessFor(reg.accessJson, accessActor, {
    appendOnly: reg.appendOnly,
  });
  if (!viewer.canView) return null;
  const visibility = await access.resolveVisibilityFilter(ctx.actor as AuthUser, {
    registryId,
    fresh: true,
  });
  const extraFilter = ctx.filterTree
    ? filterTreeSql(
        ctx.filterTree,
        registryRowFilterSqlSpec(ctx.defs, visibility.hiddenProjectIds),
        ctx.resolvedActors,
        ctx.now ?? new Date(),
        { tolerateUnknownCustomFields: true },
      )
    : undefined;
  return buildRegistryRowsWhereSql({ registryId, visibility, extraFilter });
}

/** Количество видимых актёру строк реестра, подходящих под `filterTree`. */
export async function countMatchingRegistryRows(
  prisma: Pick<TransactionClient, '$queryRaw'>,
  registries: RegistriesRepository,
  access: RegistryAccessService,
  ctx: FilterTreeEvalContext,
): Promise<number> {
  const where = await buildRegistryMatchWhere(registries, access, ctx);
  if (!where) return 0;
  const rows = await (ctx.tx ?? prisma).$queryRaw<{ count: number }[]>(
    Prisma.sql`SELECT COUNT(*)::int AS count FROM registry_rows r WHERE ${where}`,
  );
  return Number(rows[0]?.count ?? 0);
}

/** Подмножество переданных `rowIds`, видимых актёру и удовлетворяющих `filterTree`. */
export async function filterMatchingRegistryRowIds(
  prisma: Pick<TransactionClient, '$queryRaw'>,
  registries: RegistriesRepository,
  access: RegistryAccessService,
  rowIds: readonly string[],
  ctx: FilterTreeEvalContext & { filterTree: FilterGroup },
): Promise<ReadonlySet<string>> {
  if (rowIds.length === 0) return new Set();
  const where = await buildRegistryMatchWhere(registries, access, ctx);
  if (!where) return new Set();
  const rows = await (ctx.tx ?? prisma).$queryRaw<{ id: string }[]>(
    Prisma.sql`SELECT r.id FROM registry_rows r WHERE r.id = ANY(${[...new Set(rowIds)]}::uuid[]) AND (${where})`,
  );
  return new Set(rows.map((r) => r.id));
}
