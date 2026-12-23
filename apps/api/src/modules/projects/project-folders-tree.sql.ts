import { ancestorKindIdOfKey, type ListField, type ListSort } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { ancestorSortExprSql } from '../../core/lists/list-ancestor-sql.js';
import { fieldSql, type FieldSql, type ListSqlContext } from '../../core/lists/list-ext-sql.js';

/**
 * Рекурсивный CTE дерева папок одного проекта для списка папок (#469):
 * - строгая изоляция `project_id = $projectId::uuid` на обоих шагах рекурсии;
 * - защита от циклов `NOT (c.id = ANY(t.visited_ids))` и глубина `depth < 32`;
 * - `tree_sort_key` — лексикографический путь по `"order"` от корня к листу;
 * - `ancestor_map` — JSONB `kindId → { id, name, sortKey }` ближайшего предка каждого типа.
 */
export function projectTreeCteSql(projectId: string): Prisma.Sql {
  return Prisma.sql`
    WITH RECURSIVE tree AS (
      SELECT
        p.id,
        p.kind_id,
        p.name,
        0 AS depth,
        ARRAY[p.id] AS visited_ids,
        ((p."order" || '-' || p.id::text) COLLATE "C") AS tree_sort_key,
        '{}'::jsonb AS ancestor_map
      FROM project_nodes p
      WHERE p.project_id = ${projectId}::uuid AND p.parent_id IS NULL
      UNION ALL
      SELECT
        c.id,
        c.kind_id,
        c.name,
        t.depth + 1,
        t.visited_ids || c.id,
        ((t.tree_sort_key || '/' || c."order" || '-' || c.id::text) COLLATE "C"),
        t.ancestor_map || jsonb_build_object(
          t.kind_id::text,
          jsonb_build_object('id', t.id::text, 'name', t.name, 'sortKey', t.tree_sort_key)
        )
      FROM project_nodes c
      JOIN tree t ON c.parent_id = t.id
      WHERE c.project_id = ${projectId}::uuid
        AND t.depth < 32
        AND NOT (c.id = ANY(t.visited_ids))
    )
  `;
}

/** Элемент сортировки с уже построенным SQL-выражением (для `ORDER BY` и keyset-курсора). */
export interface ResolvedSortSpec {
  field: FieldSql;
  dir: 'asc' | 'desc';
  /** Байтовая коллация `COLLATE "C"` (для `tree_sort_key` и `ancestor.<kindId>` поверх base62 `fractional-index`). */
  cCollate?: boolean;
}

/**
 * Строит список выражений сортировки для страницы папок (#469):
 * - `ancestor.<kindId>` сортируется по `sortKey` предка в дереве проекта (`COLLATE "C"`);
 * - при `appendTreeOrder = true` (когда пользователь не задал свою сортировку) добавляется
 *   `t.tree_sort_key COLLATE "C" ASC`, чтобы строки внутри группы шли в порядке дерева проекта.
 */
export function resolveFolderSortSpecs(
  sorts: readonly ListSort[],
  ctx: ListSqlContext,
  appendTreeOrder: boolean,
): ResolvedSortSpec[] {
  const specs: ResolvedSortSpec[] = sorts.map((sort) => {
    const ancKindId = ancestorKindIdOfKey(sort.field);
    if (ancKindId !== null && ctx.ancestorColumn) {
      return {
        field: { expr: ancestorSortExprSql(ctx.ancestorColumn, ancKindId), cast: 'text' },
        dir: sort.dir,
        cCollate: true,
      };
    }
    return { field: fieldSql(sort.field, ctx), dir: sort.dir };
  });
  if (appendTreeOrder) {
    specs.push({
      field: { expr: Prisma.sql`(t.tree_sort_key COLLATE "C")`, cast: 'text' },
      dir: 'asc',
      cCollate: true,
    });
  }
  return specs;
}

/** `ORDER BY` по разрешённым выражениям сортировки с финальным `n.id ASC` (I7). */
export function resolvedOrderSql(
  specs: readonly ResolvedSortSpec[],
  idExpr: Prisma.Sql,
): Prisma.Sql {
  const parts = specs.map(
    (s) => Prisma.sql`${s.field.expr} ${Prisma.raw(s.dir === 'desc' ? 'DESC' : 'ASC')} NULLS LAST`,
  );
  parts.push(Prisma.sql`${idExpr} ASC`);
  return Prisma.join(parts, ', ');
}

/** `ORDER BY` для `GROUP BY 1`: при группировке по `ancestor.<kindId>` группы идут по дереву проекта. */
export function folderGroupOrderSql(groupField: ListField, ancestorColumn: Prisma.Sql): Prisma.Sql {
  const ancKindId = ancestorKindIdOfKey(groupField);
  if (ancKindId === null) return Prisma.sql`1 NULLS LAST`;
  return Prisma.sql`min(${ancestorSortExprSql(ancestorColumn, ancKindId)}) ASC NULLS LAST, 1 ASC NULLS LAST`;
}

/** Keyset-условие «строго после курсора» по разрешённым выражениям сортировки (NULLS LAST). */
export function resolvedKeysetAfterSql(
  values: readonly (string | number | null)[],
  id: string,
  specs: readonly ResolvedSortSpec[],
  idExpr: Prisma.Sql,
): Prisma.Sql {
  const step = (index: number): Prisma.Sql => {
    if (index >= specs.length) return Prisma.sql`${idExpr} > ${id}::uuid`;
    const { field, dir, cCollate } = specs[index]!;
    const val = values[index] ?? null;
    const rest = step(index + 1);
    if (val === null) return Prisma.sql`(${field.expr} IS NULL AND ${rest})`;
    const param =
      field.cast === 'numeric'
        ? Prisma.sql`${val}::numeric`
        : field.cast === 'timestamptz'
          ? Prisma.sql`${val}::timestamptz`
          : field.cast === 'uuid'
            ? Prisma.sql`${val}::uuid`
            : cCollate
              ? Prisma.sql`(${val}::text COLLATE "C")`
              : Prisma.sql`${val}::text`;
    const op = Prisma.raw(dir === 'desc' ? '<' : '>');
    return Prisma.sql`(${field.expr} IS NULL OR ${field.expr} ${op} ${param} OR (${field.expr} = ${param} AND ${rest}))`;
  };
  return step(0);
}

/** Извлекает очищенную карту предков `kindId → { id, name }` из JSONB `t.ancestor_map`. */
export function parseAncestorMap(
  raw: unknown,
): Record<string, { id: string; name: string }> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const result: Record<string, { id: string; name: string }> = {};
  for (const [kindId, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (!entry || typeof entry !== 'object') continue;
    const { id, name } = entry as { id?: unknown; name?: unknown };
    if (typeof id === 'string' && typeof name === 'string') {
      result[kindId] = { id, name };
    }
  }
  return Object.keys(result).length > 0 ? result : undefined;
}
