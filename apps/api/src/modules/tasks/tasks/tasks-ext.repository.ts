import { Injectable } from '@nestjs/common';
import {
  ErrorCode,
  statesOfPhase,
  type ListField,
  type ListSort,
  type ListTasksQuery,
  type ListTotal,
} from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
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
import { taskListSelect, type TaskListRow } from './task-row.js';
import {
  mapTaskExportRow,
  normalizeGroupKey,
  normalizeSortValue,
  type TaskExportRow,
} from './tasks-ext.mapper.js';
import {
  aliasAs,
  buildTaskFeedFiltersSql,
  DECIDED_JOIN,
  taskListSqlContext,
  whereNeedsDecided,
} from './tasks-ext-sql.helper.js';

export { taskListSqlContext };

export interface TaskExtPage {
  ids: string[];
  /** Значения полей сортировки построчно (порядок sorts) — для курсора. */
  sortValues: (string | number | null)[][];
  /** Последнее решение: taskId → (актёр, момент). */
  decided: Map<string, { by: string | null; at: Date | null }>;
}

/**
 * Ext-чтения задач (#435): страница/группы/итоги сырым SQL поверх той же
 * видимости (visibleTasksSql) — Prisma не сортирует по JSONB-атрибутам
 * (research 27.11). WHERE собирает сервис; репозиторий исполняет.
 */
@Injectable()
export class TasksExtRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Фильтры фида поверх видимости — SQL-эквивалент feedFilters того же запроса. */
  feedFiltersSql(
    q: ListTasksQuery,
    me: string,
    now: Date,
    hiddenProjectIds: readonly string[] = [],
  ): Prisma.Sql[] {
    return buildTaskFeedFiltersSql(q, me, now, hiddenProjectIds);
  }

  /** Возвращает подмножество id задач из `ids`, видимых смотрящему (маскировка `parentId`, #1794). */
  async visibleTaskIds(
    ids: readonly string[],
    visibilityWhere: Prisma.TaskWhereInput,
  ): Promise<Set<string>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Set();
    const rows = await this.prisma.task.findMany({
      where: { id: { in: unique }, deletedAt: null, AND: [visibilityWhere] },
      select: { id: true },
    });
    return new Set(rows.map((row) => row.id));
  }

  /** Страница ключей: id + значения сортировок + решение, +1 строка — признак следующей страницы. */
  async page(
    where: Prisma.Sql,
    sorts: readonly ListSort[],
    cursor: ListExtCursor | undefined,
    limit: number,
    ctx: ListSqlContext,
    defaultOrder?: 'activity' | 'stage',
  ): Promise<TaskExtPage> {
    const useActivity = sorts.length === 0 && defaultOrder === 'activity';
    const useStage = sorts.length === 0 && defaultOrder === 'stage';
    const order = useActivity
      ? Prisma.sql`t.updated_at DESC, t.id DESC`
      : useStage
        ? Prisma.sql`t.stage_order ASC, t.id ASC`
        : orderSql(sorts, ctx);
    let keyset: Prisma.Sql | null = null;
    if (cursor) {
      if (useActivity && typeof cursor.o[0] === 'string') {
        if (!isValidIsoCalendarDate(cursor.o[0])) {
          throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Invalid cursor', undefined, 400);
        }
        // Передаём ISO-строку напрямую в `::timestamptz`, сохраняя микросекунды (W1-16).
        const ts = cursor.o[0];
        keyset = Prisma.sql`((t.updated_at < ${ts}::timestamptz) OR (t.updated_at = ${ts}::timestamptz AND t.id < ${cursor.id}::uuid))`;
      } else if (useStage && typeof cursor.o[0] === 'string') {
        keyset = Prisma.sql`((t.stage_order > ${cursor.o[0]}::text) OR (t.stage_order = ${cursor.o[0]}::text AND t.id > ${cursor.id}::uuid))`;
      } else {
        keyset = keysetAfterSql(cursor, sorts, ctx);
      }
    }
    const needsDecidedInQuery =
      sorts.some((s) => s.field === 'decidedBy' || s.field === 'decidedAt') ||
      whereNeedsDecided(where);
    const extraSortSelect = useActivity
      ? Prisma.sql`, (${timestamptzCursorSql(Prisma.sql`t.updated_at`)}) AS s0`
      : useStage
        ? Prisma.sql`, t.stage_order AS s0`
        : sorts.length > 0
          ? Prisma.sql`, ${Prisma.join(
              sorts.map(
                (sort, i) =>
                  Prisma.sql`(${cursorSelectSql(fieldSql(sort.field, ctx))}) AS s${Prisma.raw(String(i))}`,
              ),
              ', ',
            )}`
          : Prisma.empty;
    const rows = await this.prisma.$queryRaw<Record<string, unknown>[]>`
      SELECT t.id AS id${
        needsDecidedInQuery
          ? Prisma.sql`, d.decided_by AS decided_by, d.decided_at AS decided_at`
          : Prisma.empty
      }${extraSortSelect}
      FROM tasks t
      ${needsDecidedInQuery ? DECIDED_JOIN : Prisma.empty}
      WHERE ${where}${keyset ? Prisma.sql` AND ${keyset}` : Prisma.empty}
      ORDER BY ${order}
      LIMIT ${limit + 1}::int`;
    const ids: string[] = [];
    const sortValues: (string | number | null)[][] = [];
    const decided = new Map<string, { by: string | null; at: Date | null }>();
    for (const row of rows) {
      const id = String(row.id);
      ids.push(id);
      if (needsDecidedInQuery) {
        decided.set(id, {
          by:
            row.decided_by === null || row.decided_by === undefined ? null : String(row.decided_by),
          at: row.decided_at instanceof Date ? row.decided_at : null,
        });
      }
      if (useActivity || useStage) {
        sortValues.push([normalizeSortValue(row.s0)]);
      } else {
        sortValues.push(sorts.map((_, i) => normalizeSortValue(row[`s${i}`])));
      }
    }
    if (!needsDecidedInQuery && ids.length > 0) {
      const decidedRows = await this.prisma.$queryRaw<
        { entity_id: string; decided_by: string | null; decided_at: Date | null }[]
      >`
        SELECT DISTINCT ON (tr.entity_id)
          tr.entity_id::text AS entity_id,
          tr.actor_id::text AS decided_by,
          tr.created_at AS decided_at
        FROM transition_records tr
        WHERE tr.entity_kind = 'task'
          AND tr.entity_id = ANY(${ids}::uuid[])
          AND tr.actor_id IS NOT NULL
        ORDER BY tr.entity_id, tr.created_at DESC, tr.id DESC`;
      for (const id of ids) decided.set(id, { by: null, at: null });
      for (const r of decidedRows) {
        decided.set(r.entity_id, {
          by: r.decided_by ?? null,
          at: r.decided_at instanceof Date ? r.decided_at : null,
        });
      }
    }
    return { ids, sortValues, decided };
  }

  /** Счётчики задач по стадиям (всего и просрочено) по SQL-условию `where` (#1319). */
  async stageCountsSql(
    where: Prisma.Sql,
    now: Date,
  ): Promise<{
    all: { stageId: string; _count: { _all: number } }[];
    overdue: { stageId: string; _count: { _all: number } }[];
  }> {
    const needsDecided = whereNeedsDecided(where);
    const open = Prisma.join(
      statesOfPhase('open').map((s) => Prisma.sql`${s}::text`),
      ', ',
    );
    const rows = await this.prisma.$queryRaw<
      { stage_id: string; total: number; overdue_cnt: number }[]
    >`
      SELECT
        t.stage_id::text AS stage_id,
        count(*)::int AS total,
        count(*) FILTER (WHERE t.deadline < ${now}::timestamptz AND t.system_state IN (${open}))::int AS overdue_cnt
      FROM tasks t
      ${needsDecided ? DECIDED_JOIN : Prisma.empty}
      WHERE ${where}
      GROUP BY t.stage_id`;
    return {
      all: rows.map((r) => ({ stageId: r.stage_id, _count: { _all: r.total } })),
      overdue: rows
        .filter((r) => r.overdue_cnt > 0)
        .map((r) => ({ stageId: r.stage_id, _count: { _all: r.overdue_cnt } })),
    };
  }

  /** Итоги по всей выборке: count + агрегаты (одной строкой, алиасы t0..tN). */
  async totals(
    where: Prisma.Sql,
    totals: readonly ListTotal[],
    ctx: ListSqlContext,
  ): Promise<Record<string, unknown>> {
    const needsDecided =
      whereNeedsDecided(where) ||
      totals.some((t) => 'field' in t && (t.field === 'decidedBy' || t.field === 'decidedAt'));
    const parts = totals.map((total, i) => aliasAs(totalSelectSql(total, ctx), `t${i}`));
    const rows = await this.prisma.$queryRaw<Record<string, unknown>[]>`
      SELECT count(*)::int AS count${
        parts.length > 0 ? Prisma.sql`, ${Prisma.join(parts, ', ')}` : Prisma.empty
      }
      FROM tasks t
      ${needsDecided ? DECIDED_JOIN : Prisma.empty}
      WHERE ${where}`;
    return rows[0] ?? { count: 0 };
  }

  /** Группы по всей выборке: ключ, счётчик, агрегаты; порядок — по ключу NULLS LAST. */
  async groups(
    where: Prisma.Sql,
    groupField: ListField,
    totals: readonly ListTotal[],
    ctx: ListSqlContext,
  ): Promise<{ key: string | number | null; count: number; totals: unknown[] }[]> {
    const needsDecided =
      whereNeedsDecided(where) ||
      groupField === 'decidedBy' ||
      groupField === 'decidedAt' ||
      totals.some((t) => 'field' in t && (t.field === 'decidedBy' || t.field === 'decidedAt'));
    const key = groupKeySql(groupField, ctx);
    const parts = totals.map((total, i) => aliasAs(totalSelectSql(total, ctx), `t${i}`));
    const rows = await this.prisma.$queryRaw<Record<string, unknown>[]>`
      SELECT (${key}) AS key, count(*)::int AS count${
        parts.length > 0 ? Prisma.sql`, ${Prisma.join(parts, ', ')}` : Prisma.empty
      }
      FROM tasks t
      ${needsDecided ? DECIDED_JOIN : Prisma.empty}
      WHERE ${where}
      GROUP BY 1
      ORDER BY 1 NULLS LAST`;
    return rows.map((row) => ({
      key: normalizeGroupKey(row.key),
      count: Number(row.count ?? 0),
      totals: totals.map((_, i) => row[`t${i}`] ?? null),
    }));
  }

  /** Полные строки страницы по id (гидратация DTO). */
  rowsByIds(ids: readonly string[], viewerId: string): Promise<TaskListRow[]> {
    return this.prisma.task.findMany({
      where: { id: { in: [...ids] } },
      select: taskListSelect(viewerId),
    });
  }

  /** Страница выгрузки CSV (#435): сырые колонки строки + значения сортировок для курсора. */
  async exportPage(
    where: Prisma.Sql,
    sorts: readonly ListSort[],
    cursor: ListExtCursor | undefined,
    limit: number,
    ctx: ListSqlContext,
  ): Promise<{ rows: TaskExportRow[]; next: ListExtCursor | null }> {
    const order = orderSql(sorts, ctx);
    const keyset = cursor ? keysetAfterSql(cursor, sorts, ctx) : null;
    const rows = await this.prisma.$queryRaw<Record<string, unknown>[]>`
      SELECT t.id AS id, t.number AS number, t.title AS title, t.stage_id AS "stageId",
        t.deadline AS deadline, t.created_at AS "createdAt", t.assignee_id AS "assigneeId",
        t.creator_id AS "creatorId", t.system_state AS "systemState",
        t.completed_at AS "completedAt",
        t.type_id AS "typeId", t.project_id AS "projectId", t.node_id AS "nodeId",
        t.custom_fields AS "customFields", d.decided_by AS "decidedBy", d.decided_at AS "decidedAt"${
          sorts.length > 0
            ? Prisma.sql`, ${Prisma.join(
                sorts.map(
                  (sort, i) =>
                    Prisma.sql`(${cursorSelectSql(fieldSql(sort.field, ctx))}) AS s${Prisma.raw(String(i))}`,
                ),
                ', ',
              )}`
            : Prisma.empty
        }
      FROM tasks t
      ${DECIDED_JOIN}
      WHERE ${where}${keyset ? Prisma.sql` AND ${keyset}` : Prisma.empty}
      ORDER BY ${order}
      LIMIT ${limit + 1}::int`;
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const lastRow = page[page.length - 1];
    return {
      rows: page.map(mapTaskExportRow),
      next:
        hasMore && lastRow
          ? {
              o: sorts.map((_, i) => normalizeSortValue(lastRow[`s${i}`])),
              id: String(lastRow.id),
            }
          : null,
    };
  }

  /** Счёт строк той же выборкой (выбор синхронной/фоновой выгрузки, #435). */
  async count(where: Prisma.Sql): Promise<number> {
    const rows = await this.prisma.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count FROM tasks t ${whereNeedsDecided(where) ? DECIDED_JOIN : Prisma.empty} WHERE ${where}`;
    return Number(rows[0]?.count ?? 0);
  }
}
