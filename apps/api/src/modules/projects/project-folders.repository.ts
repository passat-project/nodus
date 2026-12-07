import { Injectable } from '@nestjs/common';
import type { ListField, ListSort, ListTotal } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import {
  fieldSql,
  groupKeySql,
  keysetAfterSql,
  orderSql,
  totalSelectSql,
  type ListExtCursor,
  type ListSqlContext,
} from '../../core/lists/list-ext-sql.js';

/** SQL-контекст папок проекта для билдеров core/lists: системных предикатов
 * (тип/стадия/состояние) у папок нет — field/stage/system_state ложны. */
export function folderListSqlContext(
  defs: ListSqlContext['defs'],
  indicatorDefs?: ListSqlContext['indicatorDefs'],
): ListSqlContext {
  const ts = (expr: Prisma.Sql) => ({ expr, cast: 'timestamptz' as const });
  const text = (expr: Prisma.Sql) => ({ expr, cast: 'text' as const });
  return {
    entity: 'folder',
    defs,
    systemExpr: {
      name: text(Prisma.sql`n.name`),
      kind: text(Prisma.sql`n.kind_id`),
      createdAt: ts(Prisma.sql`n.created_at`),
    },
    cfColumn: Prisma.sql`n.custom_fields`,
    indicatorColumn: Prisma.sql`n.indicator_values`,
    ...(indicatorDefs ? { indicatorDefs } : {}),
    idExpr: Prisma.sql`n.id`,
    systemPredicates: {},
  };
}

/**
 * Ext-чтения папок проекта (#435): список папок как вкладка-список с тем же
 * расширением (фильтр по атрибутам вида, сортировка, группы, итоги).
 * Видимость — проект целиком (проверяет сервис); рамка `n.project_id`
 * не снимается.
 */
@Injectable()
export class ProjectFoldersRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Страница ключей: id + значения сортировок (+1 — признак следующей). */
  async page(
    projectId: string,
    sorts: readonly ListSort[],
    cursor: ListExtCursor | undefined,
    limit: number,
    ctx: ListSqlContext,
    filter: Prisma.Sql,
  ): Promise<{ ids: string[]; sortValues: (string | number | null)[][] }> {
    const order = orderSql(sorts, ctx);
    const keyset = cursor ? keysetAfterSql(cursor, sorts, ctx) : null;
    const rows = await this.prisma.$queryRaw<Record<string, unknown>[]>`
      SELECT n.id AS id${
        sorts.length > 0
          ? Prisma.sql`, ${Prisma.join(
              sorts.map(
                (sort, i) =>
                  Prisma.sql`(${fieldSql(sort.field, ctx).expr}) AS s${Prisma.raw(String(i))}`,
              ),
              ', ',
            )}`
          : Prisma.empty
      }
      FROM project_nodes n
      WHERE n.project_id = ${projectId}::uuid AND ${filter}${
        keyset ? Prisma.sql` AND ${keyset}` : Prisma.empty
      }
      ORDER BY ${order}
      LIMIT ${limit + 1}::int`;
    return {
      ids: rows.map((row) => String(row.id)),
      sortValues: rows.map((row) => sorts.map((_, i) => normalize(row[`s${i}`]))),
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
    const rows = await this.prisma.$queryRaw<Record<string, unknown>[]>`
      SELECT count(*)::int AS count${
        parts.length > 0 ? Prisma.sql`, ${Prisma.join(parts, ', ')}` : Prisma.empty
      }
      FROM project_nodes n
      WHERE n.project_id = ${projectId}::uuid AND ${filter}`;
    return rows[0] ?? { count: 0 };
  }

  /** Группы папок: ключ, счётчик, агрегаты (порядок — ключ). */
  async groups(
    projectId: string,
    groupField: ListField,
    totals: readonly ListTotal[],
    ctx: ListSqlContext,
    filter: Prisma.Sql,
  ): Promise<{ key: string | number | null; count: number; totals: unknown[] }[]> {
    const key = groupKeySql(groupField, ctx);
    const parts = totals.map(
      (total, i) => Prisma.sql`(${totalSelectSql(total, ctx)}) AS ${Prisma.raw(`"t${i}"`)}`,
    );
    const rows = await this.prisma.$queryRaw<Record<string, unknown>[]>`
      SELECT (${key}) AS key, count(*)::int AS count${
        parts.length > 0 ? Prisma.sql`, ${Prisma.join(parts, ', ')}` : Prisma.empty
      }
      FROM project_nodes n
      WHERE n.project_id = ${projectId}::uuid AND ${filter}
      GROUP BY 1
      ORDER BY 1 NULLS LAST`;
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
    const rows = await this.prisma.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count FROM project_nodes n
      WHERE n.project_id = ${projectId}::uuid AND ${filter}`;
    return Number(rows[0]?.count ?? 0);
  }

  /** Страница выгрузки CSV (#435): сырые колонки + значения сортировок. */
  async exportPage(
    projectId: string,
    sorts: readonly ListSort[],
    cursor: ListExtCursor | undefined,
    limit: number,
    ctx: ListSqlContext,
    filter: Prisma.Sql,
  ): Promise<{
    rows: {
      id: string;
      kindId: string;
      name: string;
      code: string | null;
      customFields: unknown;
      indicatorValues: unknown;
      createdAt: Date;
    }[];
    next: ListExtCursor | null;
  }> {
    const order = orderSql(sorts, ctx);
    const keyset = cursor ? keysetAfterSql(cursor, sorts, ctx) : null;
    const rows = await this.prisma.$queryRaw<Record<string, unknown>[]>`
      SELECT n.id AS id, n.kind_id AS "kindId", n.name AS name, n.code AS code,
        n.custom_fields AS "customFields", n.indicator_values AS "indicatorValues", n.created_at AS "createdAt"${
          sorts.length > 0
            ? Prisma.sql`, ${Prisma.join(
                sorts.map(
                  (sort, i) =>
                    Prisma.sql`(${fieldSql(sort.field, ctx).expr}) AS s${Prisma.raw(String(i))}`,
                ),
                ', ',
              )}`
            : Prisma.empty
        }
      FROM project_nodes n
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
        createdAt: row.createdAt instanceof Date ? row.createdAt : new Date(String(row.createdAt)),
      })),
      next:
        hasMore && lastRow
          ? { o: sorts.map((_, i) => normalize(lastRow[`s${i}`])), id: String(lastRow.id) }
          : null,
    };
  }
}

/** Сырая строка папки (createdAt — Date, customFields — JsonValue): DTO
 * собирает сервис ( FolderListItem — ISO-строки). */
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
