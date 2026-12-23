import { Injectable } from '@nestjs/common';
import type { ListField, ListSort, ListTotal } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import {
  cursorSelectSql,
  groupKeySql,
  totalSelectSql,
  type ListExtCursor,
  type ListSqlContext,
} from '../../core/lists/list-ext-sql.js';
import {
  folderGroupOrderSql,
  parseAncestorMap,
  projectTreeCteSql,
  resolvedKeysetAfterSql,
  resolvedOrderSql,
  resolveFolderSortSpecs,
} from './project-folders-tree.sql.js';

/** SQL-контекст папок проекта для билдеров core/lists (#435, #469):
 *  поддерживает системные поля, атрибуты `cf.*`, показатели `ind.*`,
 *  ближайших предков по виду `ancestor.<kindId>` и фильтры по виду `type_is`/`type_in`. */
export function folderListSqlContext(
  defs: ListSqlContext['defs'],
  indicatorDefs?: ListSqlContext['indicatorDefs'],
  ancestorKindIds?: ReadonlySet<string>,
): ListSqlContext {
  const ts = (expr: Prisma.Sql) => ({ expr, cast: 'timestamptz' as const });
  const text = (expr: Prisma.Sql) => ({ expr, cast: 'text' as const });
  const uuid = (expr: Prisma.Sql) => ({ expr, cast: 'uuid' as const });
  return {
    entity: 'folder',
    defs,
    systemExpr: {
      name: text(Prisma.sql`n.name`),
      kind: uuid(Prisma.sql`n.kind_id`),
      createdAt: ts(Prisma.sql`n.created_at`),
    },
    cfColumn: Prisma.sql`n.custom_fields`,
    indicatorColumn: Prisma.sql`n.indicator_values`,
    ...(indicatorDefs ? { indicatorDefs } : {}),
    ancestorColumn: Prisma.sql`t.ancestor_map`,
    ...(ancestorKindIds ? { ancestorKindIds } : {}),
    idExpr: Prisma.sql`n.id`,
    systemPredicates: {
      typeId: Prisma.sql`n.kind_id`,
    },
  };
}

/**
 * Ext-чтения папок проекта (#435, #469): список папок как вкладка-список с
 * деревом предков `ancestor.<kindId>`, порядком по дереву, фильтрами, группами и итогами.
 * Видимость — проект целиком (проверяет сервис); рамка `project_id` не снимается.
 */
@Injectable()
export class ProjectFoldersRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Страница ключей: id, значения сортировок и предки по видам (+1 — признак следующей). */
  async page(
    projectId: string,
    sorts: readonly ListSort[],
    cursor: ListExtCursor | undefined,
    limit: number,
    ctx: ListSqlContext,
    filter: Prisma.Sql,
    appendTreeOrder = false,
  ): Promise<{
    ids: string[];
    sortValues: (string | number | null)[][];
    ancestorsById: Map<string, Record<string, { id: string; name: string }>>;
  }> {
    const specs = resolveFolderSortSpecs(sorts, ctx, appendTreeOrder);
    const order = resolvedOrderSql(specs, ctx.idExpr);
    const keyset = cursor ? resolvedKeysetAfterSql(cursor.o, cursor.id, specs, ctx.idExpr) : null;
    const cte = projectTreeCteSql(projectId);
    const rows = await this.prisma.$queryRaw<Record<string, unknown>[]>`
      ${cte}
      SELECT n.id AS id, t.ancestor_map AS "ancestorMap"${
        specs.length > 0
          ? Prisma.sql`, ${Prisma.join(
              specs.map(
                (spec, i) =>
                  Prisma.sql`(${cursorSelectSql(spec.field)}) AS s${Prisma.raw(String(i))}`,
              ),
              ', ',
            )}`
          : Prisma.empty
      }
      FROM tree t
      JOIN project_nodes n ON n.id = t.id
      WHERE n.project_id = ${projectId}::uuid AND ${filter}${
        keyset ? Prisma.sql` AND ${keyset}` : Prisma.empty
      }
      ORDER BY ${order}
      LIMIT ${limit + 1}::int`;
    const ancestorsById = new Map<string, Record<string, { id: string; name: string }>>();
    for (const row of rows) {
      const parsed = parseAncestorMap(row.ancestorMap);
      if (parsed) ancestorsById.set(String(row.id), parsed);
    }
    return {
      ids: rows.map((row) => String(row.id)),
      sortValues: rows.map((row) => specs.map((_, i) => normalize(row[`s${i}`]))),
      ancestorsById,
    };
  }

  /** Итоги по всем папкам проекта (одной строкой). */
  async totals(
    projectId: string,
    totals: readonly ListTotal[],
    ctx: ListSqlContext,
    filter: Prisma.Sql,
  ): Promise<Record<string, unknown>> {
    const parts = totals.map(
      (total, i) => Prisma.sql`(${totalSelectSql(total, ctx)}) AS ${Prisma.raw(`"t${i}"`)}`,
    );
    const cte = projectTreeCteSql(projectId);
    const rows = await this.prisma.$queryRaw<Record<string, unknown>[]>`
      ${cte}
      SELECT count(*)::int AS count${
        parts.length > 0 ? Prisma.sql`, ${Prisma.join(parts, ', ')}` : Prisma.empty
      }
      FROM tree t
      JOIN project_nodes n ON n.id = t.id
      WHERE n.project_id = ${projectId}::uuid AND ${filter}`;
    return rows[0] ?? { count: 0 };
  }

  /** Группы папок: ключ, счётчик, агрегаты (для `ancestor.*` порядок — по дереву проекта). */
  async groups(
    projectId: string,
    groupField: ListField,
    totals: readonly ListTotal[],
    ctx: ListSqlContext,
    filter: Prisma.Sql,
  ): Promise<{ key: string | number | null; count: number; totals: unknown[] }[]> {
    const key = groupKeySql(groupField, ctx);
    const groupOrder = folderGroupOrderSql(groupField, Prisma.sql`t.ancestor_map`);
    const parts = totals.map(
      (total, i) => Prisma.sql`(${totalSelectSql(total, ctx)}) AS ${Prisma.raw(`"t${i}"`)}`,
    );
    const cte = projectTreeCteSql(projectId);
    const rows = await this.prisma.$queryRaw<Record<string, unknown>[]>`
      ${cte}
      SELECT (${key}) AS key, count(*)::int AS count${
        parts.length > 0 ? Prisma.sql`, ${Prisma.join(parts, ', ')}` : Prisma.empty
      }
      FROM tree t
      JOIN project_nodes n ON n.id = t.id
      WHERE n.project_id = ${projectId}::uuid AND ${filter}
      GROUP BY 1
      ORDER BY ${groupOrder}`;
    return rows.map((row) => ({
      key: normalize(row.key),
      count: Number(row.count ?? 0),
      totals: totals.map((_, i) => row[`t${i}`] ?? null),
    }));
  }

  /** Строки папок по id (гидратация DTO; порядок выравнивает сервис). */
  rowsByIds(ids: readonly string[]): Promise<FolderRow[]> {
    return this.prisma.projectNode.findMany({
      where: { id: { in: [...ids] } },
      select: {
        id: true,
        projectId: true,
        parentId: true,
        kindId: true,
        name: true,
        code: true,
        customFields: true,
        indicatorValues: true,
        order: true,
        createdAt: true,
      },
    });
  }

  /** Счёт папок той же выборкой (выгрузка CSV, #435). */
  async count(projectId: string, filter: Prisma.Sql): Promise<number> {
    const cte = projectTreeCteSql(projectId);
    const rows = await this.prisma.$queryRaw<{ count: number }[]>`
      ${cte}
      SELECT count(*)::int AS count
      FROM tree t
      JOIN project_nodes n ON n.id = t.id
      WHERE n.project_id = ${projectId}::uuid AND ${filter}`;
    return Number(rows[0]?.count ?? 0);
  }

  /** Страница выгрузки CSV (#435, #469): сырые колонки, предки и значения сортировок. */
  async exportPage(
    projectId: string,
    sorts: readonly ListSort[],
    cursor: ListExtCursor | undefined,
    limit: number,
    ctx: ListSqlContext,
    filter: Prisma.Sql,
    appendTreeOrder = false,
  ): Promise<{
    rows: {
      id: string;
      kindId: string;
      name: string;
      code: string | null;
      customFields: unknown;
      indicatorValues: unknown;
      ancestors?: Record<string, { id: string; name: string }>;
      createdAt: Date;
    }[];
    next: ListExtCursor | null;
  }> {
    const specs = resolveFolderSortSpecs(sorts, ctx, appendTreeOrder);
    const order = resolvedOrderSql(specs, ctx.idExpr);
    const keyset = cursor ? resolvedKeysetAfterSql(cursor.o, cursor.id, specs, ctx.idExpr) : null;
    const cte = projectTreeCteSql(projectId);
    const rows = await this.prisma.$queryRaw<Record<string, unknown>[]>`
      ${cte}
      SELECT n.id AS id, n.kind_id AS "kindId", n.name AS name, n.code AS code,
        n.custom_fields AS "customFields", n.indicator_values AS "indicatorValues",
        t.ancestor_map AS "ancestorMap", n.created_at AS "createdAt"${
          specs.length > 0
            ? Prisma.sql`, ${Prisma.join(
                specs.map(
                  (spec, i) =>
                    Prisma.sql`(${cursorSelectSql(spec.field)}) AS s${Prisma.raw(String(i))}`,
                ),
                ', ',
              )}`
            : Prisma.empty
        }
      FROM tree t
      JOIN project_nodes n ON n.id = t.id
      WHERE n.project_id = ${projectId}::uuid AND ${filter}${
        keyset ? Prisma.sql` AND ${keyset}` : Prisma.empty
      }
      ORDER BY ${order}
      LIMIT ${limit + 1}::int`;
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const lastRow = page[page.length - 1];
    return {
      rows: page.map((row) => ({
        id: String(row.id),
        kindId: String(row.kindId),
        name: String(row.name),
        code: row.code === null ? null : String(row.code),
        customFields: row.customFields,
        indicatorValues: row.indicatorValues,
        ancestors: parseAncestorMap(row.ancestorMap),
        createdAt: row.createdAt instanceof Date ? row.createdAt : new Date(String(row.createdAt)),
      })),
      next:
        hasMore && lastRow
          ? { o: specs.map((_, i) => normalize(lastRow[`s${i}`])), id: String(lastRow.id) }
          : null,
    };
  }
}

/** Сырая строка папки (createdAt — Date, customFields — JsonValue). */
export interface FolderRow {
  id: string;
  projectId: string;
  parentId: string | null;
  kindId: string;
  name: string;
  code: string | null;
  customFields: Prisma.JsonValue;
  indicatorValues?: Prisma.JsonValue;
  order: string;
  createdAt: Date;
}

function normalize(value: unknown): string | number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return value;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}
