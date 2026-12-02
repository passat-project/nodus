import { Injectable } from '@nestjs/common';
import type { ListField, ListLettersQuery, ListSort, ListTotal } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { escapeLikePattern } from '../../../core/database/like-pattern.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import {
  fieldSql,
  groupKeySql,
  keysetAfterSql,
  orderSql,
  totalSelectSql,
  type ListExtCursor,
  type ListSqlContext,
} from '../../../core/lists/list-ext-sql.js';

/** SQL-контекст писем для билдеров core/lists: системные поля letters,
 * атрибуты — l.custom_fields. `sentAt` — дата документа корреспондента
 * (their_date: когда отправлено входящее; у исходящего пусто). */
export function letterListSqlContext(defs: ListSqlContext['defs']): ListSqlContext {
  const ts = (expr: Prisma.Sql) => ({ expr, cast: 'timestamptz' as const });
  const text = (expr: Prisma.Sql) => ({ expr, cast: 'text' as const });
  return {
    entity: 'letter',
    defs,
    systemExpr: {
      regNumber: text(Prisma.sql`l.reg_number`),
      correspondent: text(Prisma.sql`l.counterparty_id`),
      sentAt: text(Prisma.sql`l.their_date::text`),
      createdAt: ts(Prisma.sql`l.created_at`),
      assignee: text(Prisma.sql`l.addressee_id`),
      type: text(Prisma.sql`l.type_id`),
      project: text(Prisma.sql`l.project_id`),
      stage: text(Prisma.sql`l.stage_id`),
    },
    cfColumn: Prisma.sql`l.custom_fields`,
    idExpr: Prisma.sql`l.id`,
    systemPredicates: {
      typeId: Prisma.sql`l.type_id`,
      stageId: Prisma.sql`l.stage_id`,
      systemState: Prisma.sql`l.system_state`,
    },
  };
}

/**
 * Ext-чтения писем (#435): страница/группы/итоги сырым SQL поверх той же
 * видимости, что у списков ящика (box + конфиденциальность #461 Р4).
 */
@Injectable()
export class LettersExtRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Ящик + видимость исходящих + конфиденциальность — SQL-эквивалент
   *  `boxWhere` + `outgoingVisibilityWhere` + `confidentialityWhere` (#461, #464). */
  frameSql(
    q: ListLettersQuery,
    userId: string,
    canViewConfidential: boolean,
    canRegister = false,
  ): Prisma.Sql[] {
    const and: Prisma.Sql[] = [Prisma.sql`l.deleted_at IS NULL`];
    switch (q.box) {
      case 'new':
        // «Новые» — только незарегистрированные ВХОДЯЩИЕ (#464).
        and.push(Prisma.sql`(l.registered_at IS NULL AND l.direction = 'incoming')`);
        break;
      case 'incoming':
        and.push(Prisma.sql`(l.registered_at IS NOT NULL AND l.direction = 'incoming')`);
        break;
      case 'outgoing': {
        and.push(Prisma.sql`l.direction = 'outgoing'`);
        // Видимость незарегистрированных исходящих (черновик — только автору/участникам).
        const registrarBranch = canRegister
          ? canViewConfidential
            ? Prisma.sql`OR l.system_state <> 'backlog'`
            : Prisma.sql`OR (l.system_state <> 'backlog' AND (l.confidential = false OR l.signed_by_id IS NOT NULL))`
          : canViewConfidential
            ? Prisma.sql`OR (l.system_state <> 'backlog' AND l.confidential = true)`
            : Prisma.empty;
        and.push(Prisma.sql`(
          l.registered_at IS NOT NULL
          OR l.created_by = ${userId}::uuid
          OR l.signed_by_id = ${userId}::uuid
          OR EXISTS (
            SELECT 1 FROM letter_participants lp
            WHERE lp.letter_id = l.id AND lp.user_id = ${userId}::uuid
          )
          ${registrarBranch}
        )`);
        break;
      }
      default:
        and.push(Prisma.sql`l.registered_at IS NOT NULL`);
    }
    if (q.box !== 'new' && !canViewConfidential) {
      const regAwaitingBranch = canRegister
        ? Prisma.sql`OR (l.direction = 'outgoing' AND l.registered_at IS NULL AND l.system_state <> 'backlog' AND l.signed_by_id IS NOT NULL)`
        : Prisma.empty;
      and.push(Prisma.sql`(
        l.confidential = false
        OR l.registrar_id = ${userId}::uuid
        OR l.addressee_id = ${userId}::uuid
        OR l.executor_id = ${userId}::uuid
        OR l.resolver_id = ${userId}::uuid
        OR (l.direction = 'outgoing' AND l.created_by = ${userId}::uuid)
        OR l.signed_by_id = ${userId}::uuid
        OR EXISTS (
          SELECT 1 FROM letter_participants lp
          WHERE lp.letter_id = l.id AND lp.user_id = ${userId}::uuid
        )
        ${regAwaitingBranch}
      )`);
    }
    return and;
  }

  /** Поиск реестра: тема/рег.номер/номер корреспондента/приложенные номера +
   * контрагенты по подсказке (ids — результат counterparties.searchIds). */
  searchSql(search: string, counterpartyIds: readonly string[]): Prisma.Sql {
    const needle = `%${escapeLikePattern(search)}%`;
    const parts: Prisma.Sql[] = [
      Prisma.sql`l.subject ILIKE ${needle}`,
      Prisma.sql`l.reg_number ILIKE ${needle}`,
      Prisma.sql`l.their_number ILIKE ${needle}`,
      Prisma.sql`EXISTS (
        SELECT 1 FROM letter_attached_refs lar
        WHERE lar.letter_id = l.id AND lar.number ILIKE ${needle}
      )`,
    ];
    if (counterpartyIds.length > 0) {
      parts.push(
        Prisma.sql`l.counterparty_id = ANY(${Prisma.sql`ARRAY[${Prisma.join(
          counterpartyIds.map((id) => Prisma.sql`${id}::uuid`),
          ', ',
        )}]::uuid[]`})`,
      );
    }
    return Prisma.sql`(${Prisma.join(parts, ' OR ')})`;
  }

  /** Страница ключей: id + значения сортировок (+1 — признак следующей). */
  async page(
    where: Prisma.Sql,
    sorts: readonly ListSort[],
    cursor: ListExtCursor | undefined,
    limit: number,
    ctx: ListSqlContext,
  ): Promise<{ ids: string[]; sortValues: (string | number | null)[][] }> {
    const order = orderSql(sorts, ctx);
    const keyset = cursor ? keysetAfterSql(cursor, sorts, ctx) : null;
    const rows = await this.prisma.$queryRaw<Record<string, unknown>[]>`
      SELECT l.id AS id${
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
      FROM letters l
      WHERE ${where}${keyset ? Prisma.sql` AND ${keyset}` : Prisma.empty}
      ORDER BY ${order}
      LIMIT ${limit + 1}::int`;
    return {
      ids: rows.map((row) => String(row.id)),
      sortValues: rows.map((row) => sorts.map((_, i) => normalize(row[`s${i}`]))),
    };
  }

  /** Итоги по всей выборке (одной строкой, алиасы t0..tN). */
  async totals(
    where: Prisma.Sql,
    totals: readonly ListTotal[],
    ctx: ListSqlContext,
  ): Promise<Record<string, unknown>> {
    const parts = totals.map(
      (total, i) => Prisma.sql`(${totalSelectSql(total, ctx)}) AS ${Prisma.raw(`"t${i}"`)}`,
    );
    const rows = await this.prisma.$queryRaw<Record<string, unknown>[]>`
      SELECT count(*)::int AS count${
        parts.length > 0 ? Prisma.sql`, ${Prisma.join(parts, ', ')}` : Prisma.empty
      }
      FROM letters l
      WHERE ${where}`;
    return rows[0] ?? { count: 0 };
  }

  /** Группы по всей выборке: ключ, счётчик, агрегаты (порядок — ключ). */
  async groups(
    where: Prisma.Sql,
    groupField: ListField,
    totals: readonly ListTotal[],
    ctx: ListSqlContext,
  ): Promise<{ key: string | number | null; count: number; totals: unknown[] }[]> {
    const key = groupKeySql(groupField, ctx);
    const parts = totals.map(
      (total, i) => Prisma.sql`(${totalSelectSql(total, ctx)}) AS ${Prisma.raw(`"t${i}"`)}`,
    );
    const rows = await this.prisma.$queryRaw<Record<string, unknown>[]>`
      SELECT (${key}) AS key, count(*)::int AS count${
        parts.length > 0 ? Prisma.sql`, ${Prisma.join(parts, ', ')}` : Prisma.empty
      }
      FROM letters l
      WHERE ${where}
      GROUP BY 1
      ORDER BY 1 NULLS LAST`;
    return rows.map((row) => ({
      key: normalize(row.key),
      count: Number(row.count ?? 0),
      totals: totals.map((_, i) => row[`t${i}`] ?? null),
    }));
  }

  /** Счёт строк той же выборкой (выбор синхронной/фоновой выгрузки, #435). */
  async count(where: Prisma.Sql): Promise<number> {
    const rows = await this.prisma.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count FROM letters l WHERE ${where}`;
    return Number(rows[0]?.count ?? 0);
  }

  /** Страница выгрузки CSV (#435): сырые колонки + значения сортировок. */
  async exportPage(
    where: Prisma.Sql,
    sorts: readonly ListSort[],
    cursor: ListExtCursor | undefined,
    limit: number,
    ctx: ListSqlContext,
  ): Promise<{
    rows: {
      id: string;
      regNumber: string | null;
      counterpartyId: string | null;
      theirDate: Date | null;
      createdAt: Date;
      addresseeId: string | null;
      typeId: string;
      projectId: string | null;
      stageId: string;
      customFields: unknown;
    }[];
    next: ListExtCursor | null;
  }> {
    const order = orderSql(sorts, ctx);
    const keyset = cursor ? keysetAfterSql(cursor, sorts, ctx) : null;
    const rows = await this.prisma.$queryRaw<Record<string, unknown>[]>`
      SELECT l.id AS id, l.reg_number AS "regNumber", l.counterparty_id AS "counterpartyId",
        l.their_date AS "theirDate", l.created_at AS "createdAt", l.addressee_id AS "addresseeId",
        l.type_id AS "typeId", l.project_id AS "projectId", l.stage_id AS "stageId",
        l.custom_fields AS "customFields"${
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
      FROM letters l
      WHERE ${where}${keyset ? Prisma.sql` AND ${keyset}` : Prisma.empty}
      ORDER BY ${order}
      LIMIT ${limit + 1}::int`;
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const lastRow = page[page.length - 1];
    return {
      rows: page.map((row) => ({
        id: String(row.id),
        regNumber: row.regNumber === null ? null : String(row.regNumber),
        counterpartyId: row.counterpartyId === null ? null : String(row.counterpartyId),
        theirDate: row.theirDate instanceof Date ? row.theirDate : null,
        createdAt: row.createdAt instanceof Date ? row.createdAt : new Date(String(row.createdAt)),
        addresseeId: row.addresseeId === null ? null : String(row.addresseeId),
        typeId: String(row.typeId),
        projectId: row.projectId === null ? null : String(row.projectId),
        stageId: String(row.stageId),
        customFields: row.customFields,
      })),
      next:
        hasMore && lastRow
          ? { o: sorts.map((_, i) => normalize(lastRow[`s${i}`])), id: String(lastRow.id) }
          : null,
    };
  }
}

function normalize(value: unknown): string | number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return value;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}
