import { Injectable } from '@nestjs/common';
import type { ListField, ListSort, ListTotal, RegistryRowScopeKind } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { escapeLikePattern } from '../../core/database/like-pattern.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';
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

/** Строка таблицы `registry_rows` из Prisma. */
export type RegistryRowRecord = Prisma.RegistryRowGetPayload<Record<string, never>>;

/** Набор скрытых идентификаторов контекста для фильтрации видимости строк. */
export interface RegistryVisibilitySqlFilter {
  hiddenProjectIds: readonly string[];
  hiddenTaskIds: readonly string[];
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
      voided: text(Prisma.sql`(CASE WHEN r.voided_at IS NOT NULL THEN 'true' ELSE 'false' END)`),
    },
    cfColumn: Prisma.sql`r.custom_fields`,
    idExpr: Prisma.sql`r.id`,
    systemPredicates: {},
  };
}

/** Предикаты контекстной видимости и рамки места для `registry_rows` (invoker-rights). */
export function buildRegistryRowsWhereSql(params: {
  registryId: string;
  visibility: RegistryVisibilitySqlFilter;
  voided?: 'all' | 'active' | 'voided';
  scope?: { kind: RegistryRowScopeKind; id: string };
  search?: string;
  extraFilter?: Prisma.Sql;
}): Prisma.Sql {
  const parts: Prisma.Sql[] = [Prisma.sql`r.registry_id = ${params.registryId}::uuid`];

  // Видимость контекста: строки без проекта видны всем с правом на реестр;
  // строки секретного проекта или скрытой задачи — исключены на уровне SQL.
  if (params.visibility.hiddenProjectIds.length > 0) {
    const hidden = params.visibility.hiddenProjectIds.map((id) => Prisma.sql`${id}::uuid`);
    parts.push(
      Prisma.sql`(r.project_id IS NULL OR r.project_id NOT IN (${Prisma.join(hidden, ', ')}))`,
    );
  }
  if (params.visibility.hiddenTaskIds.length > 0) {
    const hiddenTasks = params.visibility.hiddenTaskIds.map((id) => Prisma.sql`${id}::uuid`);
    parts.push(
      Prisma.sql`(r.task_id IS NULL OR r.task_id NOT IN (${Prisma.join(hiddenTasks, ', ')}))`,
    );
  }

  if (params.voided === 'active') {
    parts.push(Prisma.sql`r.voided_at IS NULL`);
  } else if (params.voided === 'voided') {
    parts.push(Prisma.sql`r.voided_at IS NOT NULL`);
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
    parts.push(
      Prisma.sql`(r.custom_fields::text ILIKE ${pattern} ESCAPE '\\' OR COALESCE(r.void_reason, '') ILIKE ${pattern} ESCAPE '\\')`,
    );
  }

  if (params.extraFilter) {
    parts.push(params.extraFilter);
  }

  return Prisma.join(parts, ' AND ');
}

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
    const sortCols = effectiveSorts.map((s, i) => aliasAs(fieldSql(s.field, ctx).expr, `s${i}`));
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

  /** Поиск одной строки по UUID и реестру. */
  findById(
    registryId: string,
    rowId: string,
    tx?: TransactionClient,
  ): Promise<RegistryRowRecord | null> {
    return this.db(tx).registryRow.findFirst({ where: { id: rowId, registryId } });
  }

  /** Поиск одной строки по UUID (без знания registryId — для портов формул/ссылок). */
  findByRowId(rowId: string, tx?: TransactionClient): Promise<RegistryRowRecord | null> {
    return this.db(tx).registryRow.findUnique({ where: { id: rowId } });
  }

  /** Выборка неаннулированных строк реестра в рамке (для ВПР, общей выборки и шагов). */
  findActiveInScope(
    params: {
      registryId: string;
      projectId?: string | null;
      nodeId?: string | null;
      taskId?: string | null;
      letterId?: string | null;
      limit: number;
      orderDir?: 'asc' | 'desc';
    },
    tx?: TransactionClient,
  ): Promise<RegistryRowRecord[]> {
    return this.db(tx).registryRow.findMany({
      where: {
        registryId: params.registryId,
        voidedAt: null,
        ...(params.projectId !== undefined ? { projectId: params.projectId } : {}),
        ...(params.nodeId !== undefined ? { nodeId: params.nodeId } : {}),
        ...(params.taskId !== undefined ? { taskId: params.taskId } : {}),
        ...(params.letterId !== undefined ? { letterId: params.letterId } : {}),
      },
      orderBy: [{ createdAt: params.orderDir ?? 'asc' }, { id: params.orderDir ?? 'asc' }],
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
  updateCustomFields(
    rowId: string,
    customFields: Prisma.InputJsonValue,
    tx?: TransactionClient,
  ): Promise<RegistryRowRecord> {
    return this.db(tx).registryRow.update({
      where: { id: rowId },
      data: { customFields },
    });
  }

  /** Пометка строки аннулированной с обязательной причиной. */
  voidRow(
    rowId: string,
    voidedById: string,
    voidReason: string,
    tx?: TransactionClient,
  ): Promise<RegistryRowRecord> {
    return this.db(tx).registryRow.update({
      where: { id: rowId },
      data: { voidedAt: new Date(), voidedById, voidReason },
    });
  }

  /** Подсчёт строк реестров с заполненным атрибутом (для окна удаления атрибута). */
  async countWithField(fieldId: string, tx?: TransactionClient): Promise<number> {
    const db = this.db(tx);
    const rows = await db.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count
      FROM registry_rows
      WHERE custom_fields ? ${fieldId}`;
    return Number(rows[0]?.count ?? 0);
  }

  /** Удаление ключа удалённого атрибута из JSONB всех строк (фоновая уборка). */
  async removeFieldKey(fieldId: string, tx?: TransactionClient): Promise<number> {
    const db = this.db(tx);
    return db.$executeRaw`
      UPDATE registry_rows
      SET custom_fields = custom_fields - ${fieldId}
      WHERE custom_fields ? ${fieldId}`;
  }
}
