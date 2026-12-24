import { Injectable } from '@nestjs/common';
import {
  ErrorCode,
  type ListField,
  type ListLettersQuery,
  type ListSort,
  type ListTotal,
} from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { escapeLikePattern } from '../../../core/database/like-pattern.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { isValidIsoCalendarDate } from '../../../core/lists/list-ext-cursor.js';
import {
  cursorSelectSql,
  fieldSql,
  groupKeySql,
  keysetAfterSql,
  orderSql,
  timestamptzCursorSql,
  totalSelectSql,
  type ListExtCursor,
  type ListSqlContext,
} from '../../../core/lists/list-ext-sql.js';
import { mapExportRow, type LetterExportRow } from './letter-export-row.js';
import { uuidArraySql } from './letter-journal-sql.js';
import { letterListSqlContext, letterSortSqlContext } from './letter-list-sql-context.js';

export { letterListSqlContext, letterSortSqlContext, type LetterExportRow };

/**
 * Ext-чтения писем (#435, #465): страница/группы/итоги сырым SQL поверх той же
 * видимости, что у списков ящика (box + конфиденциальность #461 Р4 + исходящие #464).
 */
@Injectable()
export class LettersExtRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Ящик + видимость исходящих + конфиденциальность — SQL-эквивалент
   *  `boxWhere` + `outgoingVisibilityWhere` + `confidentialityWhere` (#461, #464, #465). */
  frameSql(
    q: Partial<ListLettersQuery>,
    userId: string,
    canViewConfidential: boolean,
    canRegister = false,
    excludeConfidential = false,
  ): Prisma.Sql[] {
    const and: Prisma.Sql[] = [Prisma.sql`l.deleted_at IS NULL`];
    switch (q.box) {
      case 'new':
        and.push(
          q.preset === 'closed_unregistered'
            ? Prisma.sql`(l.registered_at IS NULL AND l.direction = 'incoming' AND l.system_state = 'closed')`
            : Prisma.sql`(l.registered_at IS NULL AND l.direction = 'incoming' AND l.system_state <> 'closed')`,
        );
        break;
      case 'incoming':
        and.push(Prisma.sql`(l.registered_at IS NOT NULL AND l.direction = 'incoming')`);
        break;
      case 'outgoing': {
        and.push(Prisma.sql`l.direction = 'outgoing'`);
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
    if (excludeConfidential) {
      and.push(Prisma.sql`l.confidential = false`);
    } else if (q.box !== 'new' && !canViewConfidential) {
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

  /** Поиск реестра: тема/рег.номер/номер корреспондента/приложенные номера + контрагенты. */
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
      parts.push(Prisma.sql`l.counterparty_id = ANY(${uuidArraySql(counterpartyIds)})`);
    }
    return Prisma.sql`(${Prisma.join(parts, ' OR ')})`;
  }

  /** Страница по умолчанию для журналов (#465): «мои действия сверху», затем свежие. */
  async defaultJournalPage(
    where: Prisma.Sql,
    prioritySql: Prisma.Sql | null,
    cursor: ListExtCursor | undefined,
    limit: number,
  ): Promise<{ ids: string[]; sortValues: (string | number | null)[][] }> {
    const axisExpr = Prisma.sql`COALESCE(l.registered_at, l.received_at)`;
    const prioExpr = prioritySql
      ? Prisma.sql`(CASE WHEN ${prioritySql} THEN 0 ELSE 1 END)`
      : Prisma.sql`0::int`;
    const orderClause = prioritySql
      ? Prisma.sql`${prioExpr} ASC, ${axisExpr} DESC, l.id DESC`
      : Prisma.sql`${axisExpr} DESC, l.id DESC`;
    let keyset: Prisma.Sql | null = null;
    if (cursor) {
      const [rawPrio, rawAxis] = cursor.o;
      if (
        cursor.o.length !== 2 ||
        (rawPrio !== 0 && rawPrio !== 1) ||
        typeof rawAxis !== 'string' ||
        !isValidIsoCalendarDate(rawAxis)
      ) {
        throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Invalid cursor');
      }
      const cPrio = rawPrio;
      const cAxis = rawAxis;
      keyset = prioritySql
        ? Prisma.sql`(
            ${prioExpr} > ${cPrio}::int
            OR (${prioExpr} = ${cPrio}::int AND ${axisExpr} < ${cAxis}::timestamptz)
            OR (${prioExpr} = ${cPrio}::int AND ${axisExpr} = ${cAxis}::timestamptz AND l.id < ${cursor.id}::uuid)
          )`
        : Prisma.sql`(
            ${axisExpr} < ${cAxis}::timestamptz
            OR (${axisExpr} = ${cAxis}::timestamptz AND l.id < ${cursor.id}::uuid)
          )`;
    }
    const rows = await this.prisma.$queryRaw<Record<string, unknown>[]>`
      SELECT l.id AS id, ${prioExpr}::int AS s0, (${timestamptzCursorSql(axisExpr)}) AS s1
      FROM letters l
      WHERE ${where}${keyset ? Prisma.sql` AND ${keyset}` : Prisma.empty}
      ORDER BY ${orderClause}
      LIMIT ${limit + 1}::int`;
    return {
      ids: rows.map((row) => String(row.id)),
      sortValues: rows.map((row) => [Number(row.s0 ?? 0), normalize(row.s1)]),
    };
  }

  /** Страница ключей с явной сортировкой: id + значения сортировок (+1 — признак следующей). */
  async page(
    where: Prisma.Sql,
    sorts: readonly ListSort[],
    cursor: ListExtCursor | undefined,
    limit: number,
    ctx: ListSqlContext,
    options?: { preserveRegNumberText?: boolean },
  ): Promise<{ ids: string[]; sortValues: (string | number | null)[][] }> {
    const sortCtx = letterSortSqlContext(ctx, options);
    const order = orderSql(sorts, sortCtx);
    const keyset = cursor ? keysetAfterSql(cursor, sorts, sortCtx) : null;
    const rows = await this.prisma.$queryRaw<Record<string, unknown>[]>`
      SELECT l.id AS id${
        sorts.length > 0
          ? Prisma.sql`, ${Prisma.join(
              sorts.map(
                (sort, i) =>
                  Prisma.sql`(${cursorSelectSql(fieldSql(sort.field, sortCtx))}) AS s${Prisma.raw(String(i))}`,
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

  /** Страница выгрузки CSV (#435, #465): сырые колонки + значения сортировок. */
  async exportPage(
    where: Prisma.Sql,
    sorts: readonly ListSort[],
    cursor: ListExtCursor | undefined,
    limit: number,
    ctx: ListSqlContext,
  ): Promise<{ rows: LetterExportRow[]; next: ListExtCursor | null }> {
    const sortCtx = letterSortSqlContext(ctx);
    const order = orderSql(sorts, sortCtx);
    const keyset = cursor ? keysetAfterSql(cursor, sorts, sortCtx) : null;
    const rows = await this.prisma.$queryRaw<Record<string, unknown>[]>`
      SELECT l.id AS id, l.reg_number AS "regNumber", l.reg_date AS "regDate",
        l.subject AS subject, l.counterparty_id AS "counterpartyId",
        l.their_date AS "theirDate", l.sent_at AS "sentAt", l.created_at AS "createdAt",
        l.response_deadline AS "responseDeadline", l.addressee_id AS "addresseeId",
        l.executor_id AS "executorId", l.resolver_id AS "resolverId",
        l.created_by AS "createdBy", l.signed_by_id AS "signedById",
        l.receipt_method_id AS "receiptMethodId", l.send_method_id AS "sendMethodId",
        l.assignments_total AS "assignmentsTotal", l.assignments_closed AS "assignmentsClosed",
        l.assignments_spent_minutes AS "assignmentsSpentMinutes", l.closed_reason AS "closedReason",
        l.type_id AS "typeId", l.project_id AS "projectId", l.stage_id AS "stageId",
        l.custom_fields AS "customFields"${
          sorts.length > 0
            ? Prisma.sql`, ${Prisma.join(
                sorts.map(
                  (sort, i) =>
                    Prisma.sql`(${cursorSelectSql(fieldSql(sort.field, sortCtx))}) AS s${Prisma.raw(String(i))}`,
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
      rows: page.map(mapExportRow),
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
