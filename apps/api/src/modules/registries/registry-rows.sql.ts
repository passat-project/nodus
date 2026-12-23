import type { RegistryRowScopeKind } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { escapeLikePattern } from '../../core/database/like-pattern.js';
import type { FilterSqlSpec } from '../../core/lists/filter-tree-sql.js';
import type { ListCfDef, ListSqlContext } from '../../core/lists/list-ext-sql.js';

/** Набор скрытых идентификаторов контекста для фильтрации видимости строк (#636). */
export interface RegistryVisibilitySqlFilter {
  hiddenProjectIds: readonly string[];
  hiddenTaskIds: readonly string[];
  hiddenLetterIds?: readonly string[];
  hiddenNodeIds?: readonly string[];
}

/** SQL-контекст строк реестра для общих билдеров `core/lists/list-ext-sql.ts`. */
export function registryRowListSqlContext(defs: ListSqlContext['defs']): ListSqlContext {
  const ts = (expr: Prisma.Sql) => ({ expr, cast: 'timestamptz' as const });
  const text = (expr: Prisma.Sql) => ({ expr, cast: 'text' as const });
  return {
    entity: 'registry_row',
    defs,
    systemExpr: {
      createdAt: ts(Prisma.sql`r.created_at`),
      author: text(Prisma.sql`r.created_by::text`),
      project: text(Prisma.sql`r.project_id::text`),
      folder: text(Prisma.sql`r.node_id::text`),
      task: text(Prisma.sql`r.task_id::text`),
    },
    cfColumn: Prisma.sql`r.custom_fields`,
    idExpr: Prisma.sql`r.id`,
    systemPredicates: {},
  };
}

/** SQL-спецификация универсального фильтра `FilterGroup` для строк реестра (#1319). */
export function registryRowFilterSqlSpec(
  defs: ReadonlyMap<string, ListCfDef>,
  hiddenProjectIds: readonly string[] = [],
): FilterSqlSpec {
  return {
    cfColumn: Prisma.sql`r.custom_fields`,
    defs,
    ...(hiddenProjectIds.length > 0 ? { hiddenProjectIds } : {}),
    fields: {
      createdAt: { kind: 'timestamptz', expr: Prisma.sql`r.created_at` },
      author: { kind: 'actor', expr: Prisma.sql`r.created_by` },
      project: { kind: 'uuid', expr: Prisma.sql`r.project_id` },
      folder: { kind: 'uuid', expr: Prisma.sql`r.node_id` },
      task: { kind: 'uuid', expr: Prisma.sql`r.task_id` },
    },
  };
}

/** Предикаты контекстной видимости и рамки места для `registry_rows` (invoker-rights). */
export function buildRegistryRowsWhereSql(params: {
  registryId: string;
  visibility: RegistryVisibilitySqlFilter;
  scope?: { kind: RegistryRowScopeKind; id: string };
  search?: string;
  extraFilter?: Prisma.Sql;
}): Prisma.Sql {
  const parts: Prisma.Sql[] = [Prisma.sql`r.registry_id = ${params.registryId}::uuid`];

  // Видимость контекста: строки секретных проектов, скрытых задач, закрытых писем
  // и недоступных папок исключаются на уровне SQL через `= ANY($1::uuid[])` (без лимита 32k параметров).
  if (params.visibility.hiddenProjectIds.length > 0) {
    const hidden = [...params.visibility.hiddenProjectIds];
    parts.push(Prisma.sql`(r.project_id IS NULL OR NOT (r.project_id = ANY(${hidden}::uuid[])))`);
  }
  if (params.visibility.hiddenTaskIds.length > 0) {
    const hiddenTasks = [...params.visibility.hiddenTaskIds];
    parts.push(Prisma.sql`(r.task_id IS NULL OR NOT (r.task_id = ANY(${hiddenTasks}::uuid[])))`);
  }
  if (params.visibility.hiddenLetterIds && params.visibility.hiddenLetterIds.length > 0) {
    const hiddenLetters = [...params.visibility.hiddenLetterIds];
    parts.push(
      Prisma.sql`(r.letter_id IS NULL OR NOT (r.letter_id = ANY(${hiddenLetters}::uuid[])))`,
    );
  }
  if (params.visibility.hiddenNodeIds && params.visibility.hiddenNodeIds.length > 0) {
    const hiddenNodes = [...params.visibility.hiddenNodeIds];
    parts.push(Prisma.sql`(r.node_id IS NULL OR NOT (r.node_id = ANY(${hiddenNodes}::uuid[])))`);
  }

  // Принудительная рамка карточки (#637): клиент снять её фильтрами не может.
  if (params.scope) {
    switch (params.scope.kind) {
      case 'project':
        parts.push(Prisma.sql`r.project_id = ${params.scope.id}::uuid`);
        break;
      case 'node':
        parts.push(Prisma.sql`r.node_id = ${params.scope.id}::uuid`);
        break;
      case 'task':
        parts.push(Prisma.sql`r.task_id = ${params.scope.id}::uuid`);
        break;
      case 'letter':
        parts.push(Prisma.sql`r.letter_id = ${params.scope.id}::uuid`);
        break;
    }
  }

  if (params.search && params.search.trim().length > 0) {
    const pattern = `%${escapeLikePattern(params.search.trim())}%`;
    parts.push(Prisma.sql`r.custom_fields::text ILIKE ${pattern} ESCAPE '\\'`);
  }

  if (params.extraFilter) {
    parts.push(params.extraFilter);
  }

  return Prisma.join(parts, ' AND ');
}

/** Восстанавливает порядок загруженных строк реестра по массиву идентификаторов `ids`. */
export function orderRegistryRowsByIds<T extends { id: string }>(
  ids: readonly string[],
  rawRows: readonly T[],
): T[] {
  const byId = new Map(rawRows.map((row) => [row.id, row]));
  return ids.map((id) => byId.get(id)).filter((row): row is T => Boolean(row));
}

/** Приводит сырое агрегированное значение SQL-итога (`bigint | number | string | null`) к JSON-типу. */
export function normalizeRegistryTotalValue(raw: unknown): string | number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'bigint') return Number(raw);
  if (typeof raw === 'number' || typeof raw === 'string') return raw;
  return String(raw);
}

/** Преобразует сырые SQL-строки групп и итогов реестра в DTO `ListGroupBucket[]` и `ListTotalValue[]`. */
export function mapRegistryAggregates(
  totalsSpec: readonly { fn: string }[],
  groupsRow: readonly { key: string | number | null; count: number; totals: unknown[] }[] | null,
  totalsRow: Record<string, unknown> | null,
) {
  const groups = groupsRow?.map((b) => ({
    key: b.key,
    count: b.count,
    totals: totalsSpec.map((t, i) => ({
      fn: t.fn,
      value: normalizeRegistryTotalValue(b.totals[i]),
    })),
  }));
  const totals = totalsRow
    ? totalsSpec.map((t, i) => ({
        fn: t.fn,
        value:
          t.fn === 'count'
            ? Number(totalsRow.count ?? 0)
            : normalizeRegistryTotalValue(totalsRow[`t${i}`]),
      }))
    : undefined;
  return { groups, totals };
}
