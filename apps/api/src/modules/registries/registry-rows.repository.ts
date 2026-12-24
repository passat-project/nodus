import { Injectable } from '@nestjs/common';
import type { ListField, ListSort, ListTotal } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';
import {
  countJsonbMultiValuesSql,
  normalizeJsonbSingleValuesSql,
} from '../../core/database/jsonb-multi.sql.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import {
  cursorSelectSql,
  fieldSql,
  groupKeySql,
  keysetAfterSql,
  orderSql,
  totalSelectSql,
  type ListExtCursor,
  type ListSqlContext,
} from '../../core/lists/list-ext-sql.js';
import {
  buildRegistryRowsWhereSql,
  registryRowListSqlContext,
  type RegistryVisibilitySqlFilter,
} from './registry-rows.sql.js';

export { buildRegistryRowsWhereSql, registryRowListSqlContext, type RegistryVisibilitySqlFilter };

/** Строка таблицы `registry_rows` из Prisma. */
export type RegistryRowRecord = Prisma.RegistryRowGetPayload<Record<string, never>>;

function aliasAs(expr: Prisma.Sql, alias: string): Prisma.Sql {
  return Prisma.sql`(${expr}) AS ${Prisma.raw(`"${alias}"`)}`;
}

function normalizeScalar(value: unknown): string | number | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'number' || typeof value === 'string') return value;
  return String(value);
}

/**
 * Репозиторий строк реестров (#636): серверная пагинация (10k+ строк),
 * фильтрация, сортировка, группировка, итоги и CRUD по `registry_rows`.
 */
@Injectable()
export class RegistryRowsRepository {
  constructor(private readonly prisma: PrismaService) {}

  private db(tx?: TransactionClient): PrismaService | TransactionClient {
    return tx ?? this.prisma;
  }

  /** Страница id + значений сортировки (keyset-пагинация с `limit + 1`). */
  async page(
    where: Prisma.Sql,
    sorts: readonly ListSort[],
    cursor: ListExtCursor | undefined,
    limit: number,
    ctx: ListSqlContext,
  ): Promise<{ ids: string[]; sortValues: (string | number | null)[][] }> {
    const effectiveSorts: readonly ListSort[] =
      sorts.length > 0 ? sorts : [{ field: 'createdAt', dir: 'desc' }];
    const sortCols = effectiveSorts.map((s, i) =>
      aliasAs(cursorSelectSql(fieldSql(s.field, ctx)), `s${i}`),
    );
    const after = cursor ? keysetAfterSql(cursor, effectiveSorts, ctx) : null;
    const fullWhere = after ? Prisma.sql`(${where}) AND (${after})` : where;
    const orderBy = orderSql(effectiveSorts, ctx);

    const rows = await this.prisma.$queryRaw<Record<string, unknown>[]>`
      SELECT r.id::text AS id, ${Prisma.join(sortCols, ', ')}
      FROM registry_rows r
      WHERE ${fullWhere}
      ORDER BY ${orderBy}
      LIMIT ${limit + 1}`;

    return {
      ids: rows.map((row) => String(row.id)),
      sortValues: rows.map((row) => effectiveSorts.map((_, i) => normalizeScalar(row[`s${i}`]))),
    };
  }

  /** Итоги по всей видимой выборке строк реестра (count + агрегаты). */
  async totals(
    where: Prisma.Sql,
    totals: readonly ListTotal[],
    ctx: ListSqlContext,
  ): Promise<Record<string, unknown>> {
    const parts = totals.map((total, i) => aliasAs(totalSelectSql(total, ctx), `t${i}`));
    const rows = await this.prisma.$queryRaw<Record<string, unknown>[]>`
      SELECT count(*)::int AS count${
        parts.length > 0 ? Prisma.sql`, ${Prisma.join(parts, ', ')}` : Prisma.empty
      }
      FROM registry_rows r
      WHERE ${where}`;
    return rows[0] ?? { count: 0 };
  }

  /** Группировка по всей видимой выборке строк реестра. */
  async groups(
    where: Prisma.Sql,
    groupField: ListField,
    totals: readonly ListTotal[],
    ctx: ListSqlContext,
  ): Promise<{ key: string | number | null; count: number; totals: unknown[] }[]> {
    const key = groupKeySql(groupField, ctx);
    const parts = totals.map((total, i) => aliasAs(totalSelectSql(total, ctx), `t${i}`));
    const rows = await this.prisma.$queryRaw<Record<string, unknown>[]>`
      SELECT (${key}) AS key, count(*)::int AS count${
        parts.length > 0 ? Prisma.sql`, ${Prisma.join(parts, ', ')}` : Prisma.empty
      }
      FROM registry_rows r
      WHERE ${where}
      GROUP BY 1
      ORDER BY 1 NULLS LAST`;
    return rows.map((row) => ({
      key: normalizeScalar(row.key),
      count: Number(row.count ?? 0),
      totals: totals.map((_, i) => row[`t${i}`] ?? null),
    }));
  }

  /** Подсчёт числа видимых строк по SQL-условию (для CSV-экспорта). */
  async countWhere(where: Prisma.Sql): Promise<number> {
    const rows = await this.prisma.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count FROM registry_rows r WHERE ${where}`;
    return Number(rows[0]?.count ?? 0);
  }

  /** Полные строки по списку UUID. */
  findManyByIds(ids: readonly string[], tx?: TransactionClient): Promise<RegistryRowRecord[]> {
    if (ids.length === 0) return Promise.resolve([]);
    return this.db(tx).registryRow.findMany({ where: { id: { in: [...ids] } } });
  }

  /** Блокировка одной строки реестра `FOR UPDATE` для исключения Lost Update JSONB (DATA-03). */
  async lockForUpdate(tx: TransactionClient, registryId: string, rowId: string): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM registry_rows
      WHERE id = ${rowId}::uuid AND registry_id = ${registryId}::uuid
      FOR UPDATE`;
    return rows.length > 0;
  }

  /** Блокировка нескольких строк реестра в стабильном порядке `ORDER BY id ASC` (DATA-03). */
  async lockManyForUpdate(tx: TransactionClient, rowIds: readonly string[]): Promise<string[]> {
    const unique = [...new Set(rowIds)].sort();
    if (unique.length === 0) return [];
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM registry_rows
      WHERE id = ANY(${unique}::uuid[])
      ORDER BY id ASC
      FOR UPDATE`;
    return rows.map((row) => row.id);
  }

  /** Поиск одной строки по UUID и реестру. */
  findById(registryId: string, rowId: string, tx?: TransactionClient) {
    return this.db(tx).registryRow.findFirst({ where: { id: rowId, registryId } });
  }

  /** Поиск одной строки по UUID (без знания registryId — для портов формул/ссылок). */
  findByRowId(rowId: string, tx?: TransactionClient) {
    return this.db(tx).registryRow.findUnique({ where: { id: rowId } });
  }

  /** Уникальные контексты строк реестра одним сканом индекса `registry_id` (PERF-03). */
  async distinctContextIds(
    registryId: string,
    tx?: TransactionClient,
  ): Promise<{ taskIds: string[]; letterIds: string[]; orphanNodeIds: string[] }> {
    return this.distinctContextIdsMany([registryId], tx);
  }

  /** Уникальные контексты строк сразу по группе реестров одним SQL-запросом (без N+1 в BI). */
  async distinctContextIdsMany(
    registryIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<{ taskIds: string[]; letterIds: string[]; orphanNodeIds: string[] }> {
    const unique = [...new Set(registryIds)];
    if (unique.length === 0) {
      return { taskIds: [], letterIds: [], orphanNodeIds: [] };
    }
    const db = this.db(tx);
    const rows = await db.$queryRaw<
      { taskIds: string[] | null; letterIds: string[] | null; orphanNodeIds: string[] | null }[]
    >`
      SELECT
        COALESCE(array_agg(DISTINCT task_id::text) FILTER (WHERE task_id IS NOT NULL), ARRAY[]::text[]) AS "taskIds",
        COALESCE(array_agg(DISTINCT letter_id::text) FILTER (WHERE letter_id IS NOT NULL), ARRAY[]::text[]) AS "letterIds",
        COALESCE(array_agg(DISTINCT node_id::text) FILTER (WHERE node_id IS NOT NULL), ARRAY[]::text[]) AS "orphanNodeIds"
      FROM registry_rows
      WHERE registry_id = ANY(${unique}::uuid[])`;
    const row = rows[0];
    return {
      taskIds: row?.taskIds ?? [],
      letterIds: row?.letterIds ?? [],
      orphanNodeIds: row?.orphanNodeIds ?? [],
    };
  }

  /** Выборка строк реестра в рамке с поддержкой keyset-прохода (ВПР, общая выборка и шаги 10k+). */
  findActiveInScope(
    params: {
      registryId: string;
      projectId?: string | null;
      nodeId?: string | null;
      taskId?: string | null;
      letterId?: string | null;
      limit: number;
      orderDir?: 'asc' | 'desc';
      after?: { createdAt: Date; id: string };
    },
    tx?: TransactionClient,
  ): Promise<RegistryRowRecord[]> {
    const dir = params.orderDir ?? 'asc';
    const cmp = dir === 'desc' ? 'lt' : 'gt';
    const afterWhere = params.after
      ? {
          OR: [
            { createdAt: { [cmp]: params.after.createdAt } },
            { createdAt: params.after.createdAt, id: { [cmp]: params.after.id } },
          ],
        }
      : undefined;
    return this.db(tx).registryRow.findMany({
      where: {
        registryId: params.registryId,
        ...(params.projectId !== undefined ? { projectId: params.projectId } : {}),
        ...(params.nodeId !== undefined ? { nodeId: params.nodeId } : {}),
        ...(params.taskId !== undefined ? { taskId: params.taskId } : {}),
        ...(params.letterId !== undefined ? { letterId: params.letterId } : {}),
        ...(afterWhere ? { AND: [afterWhere] } : {}),
      },
      orderBy: [{ createdAt: dir }, { id: dir }],
      take: params.limit,
    });
  }

  /** Создание строки реестра. */
  create(
    data: {
      id: string;
      registryId: string;
      projectId: string | null;
      nodeId: string | null;
      taskId: string | null;
      letterId: string | null;
      customFields: Prisma.InputJsonValue;
      createdBy: string;
    },
    tx?: TransactionClient,
  ): Promise<RegistryRowRecord> {
    return this.db(tx).registryRow.create({ data });
  }

  /** Обновление колонок `custom_fields` строки. */
  updateCustomFields(rowId: string, customFields: Prisma.InputJsonValue, tx?: TransactionClient) {
    return this.db(tx).registryRow.update({ where: { id: rowId }, data: { customFields } });
  }

  /** Строки реестра, ссылающиеся на запись `refId` через любое JSONB-поле (keyset-пагинация, W10-01). */
  async findIdsReferencingValue(
    registryId: string,
    refId: string,
    tx?: TransactionClient,
    opts: { afterId?: string; limit?: number } = {},
  ): Promise<string[]> {
    const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500);
    const afterSql = opts.afterId ? Prisma.sql`AND id > ${opts.afterId}::uuid` : Prisma.empty;
    const rows = await this.db(tx).$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM registry_rows
      WHERE registry_id = ${registryId}::uuid
        ${afterSql}
        AND EXISTS (SELECT 1 FROM jsonb_each_text(custom_fields) kv WHERE kv.value = ${refId})
      ORDER BY id ASC
      LIMIT ${limit}`;
    return rows.map((r) => r.id);
  }

  /** Удаление строки реестра по UUID (выданные номера счётчиков в `number_assignments` сохраняются). */
  async deleteById(rowId: string, tx?: TransactionClient): Promise<void> {
    await this.db(tx).registryRow.delete({ where: { id: rowId } });
  }

  /** Подсчёт строк реестров с заполненным атрибутом (для окна удаления атрибута). */
  async countWithField(fieldId: string, tx?: TransactionClient): Promise<number> {
    const rows = await this.db(tx).$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count FROM registry_rows WHERE custom_fields ? ${fieldId}`;
    return Number(rows[0]?.count ?? 0);
  }

  /** Число строк реестров с > 1 значением в массиве атрибута (#1748). */
  async countWithMultiField(fieldId: string, tx?: TransactionClient): Promise<number> {
    const rows = await this.db(tx).$queryRaw<{ count: bigint }[]>(
      countJsonbMultiValuesSql('registry_rows', fieldId),
    );
    return Number(rows[0]?.count ?? 0);
  }

  /** Нормализует `[x] → x` и удаляет `[]` в строках реестров при сужении `multiple` (#1748). */
  async normalizeSingleField(fieldId: string, tx?: TransactionClient): Promise<void> {
    await this.db(tx).$executeRaw(normalizeJsonbSingleValuesSql('registry_rows', fieldId));
  }

  /** Удаление ключа удалённого атрибута из JSONB всех строк (фоновая уборка). */
  async removeFieldKey(fieldId: string, tx?: TransactionClient): Promise<number> {
    return this.db(tx).$executeRaw`
      UPDATE registry_rows SET custom_fields = custom_fields - ${fieldId}
      WHERE custom_fields ? ${fieldId}`;
  }

  /** Есть ли строки реестров, привязанные к указанной папке структуры (защита от сирот). */
  async hasForNode(nodeId: string, tx?: TransactionClient): Promise<boolean> {
    const row = await this.db(tx).registryRow.findFirst({
      where: { nodeId },
      select: { id: true },
    });
    return row !== null;
  }

  /** Синхронизирует `project_id`/`node_id` строк реестра при переносе задачи, письма или удалении папки (BIZ-09). */
  async syncContextByHost(
    where: { taskId: string } | { letterId: string } | { nodeId: string },
    data: { projectId?: string | null; nodeId?: string | null },
    tx?: TransactionClient,
  ): Promise<number> {
    return (await this.db(tx).registryRow.updateMany({ where, data })).count;
  }
}
