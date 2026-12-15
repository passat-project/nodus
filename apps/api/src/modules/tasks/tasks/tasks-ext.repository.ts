import { Injectable } from '@nestjs/common';
import {
  statesOfPhase,
  type ListField,
  type ListSort,
  type ListTasksQuery,
  type ListTotal,
} from '@nodus/contracts';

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
import { taskListSelect, type TaskListRow } from './task-row.js';
import {
  mapTaskExportRow,
  normalizeGroupKey,
  normalizeSortValue,
  type TaskExportRow,
} from './tasks-ext.mapper.js';

/** «Кто решил/когда» (#435): последнее решение человека по журналу переходов
 * (общий журнал ADR-0024 п.4 — plain UUID по конструктору сущностей, здесь
 * только читается). LATERAL — один визит на строку страницы. */
const DECIDED_JOIN = Prisma.sql`
  LEFT JOIN LATERAL (
    SELECT tr.actor_id AS decided_by, tr.created_at AS decided_at
    FROM transition_records tr
    WHERE tr.entity_kind = 'task' AND tr.entity_id = t.id AND tr.actor_id IS NOT NULL
    ORDER BY tr.created_at DESC, tr.id DESC
    LIMIT 1
  ) d ON true`;

/** SQL-контекст задач для билдеров core/lists: системные поля tasks (+ d.* —
 * колонки решения из DECIDED_JOIN), атрибуты — t.custom_fields. */
export function taskListSqlContext(defs: ListSqlContext['defs']): ListSqlContext {
  const ts = (expr: Prisma.Sql) => ({ expr, cast: 'timestamptz' as const });
  const text = (expr: Prisma.Sql) => ({ expr, cast: 'text' as const });
  return {
    entity: 'task',
    defs,
    systemExpr: {
      number: { expr: Prisma.sql`t.number`, cast: 'numeric' },
      title: text(Prisma.sql`t.title`),
      stage: text(Prisma.sql`t.stage_id`),
      deadline: ts(Prisma.sql`t.deadline`),
      createdAt: ts(Prisma.sql`t.created_at`),
      assignee: text(Prisma.sql`t.assignee_id`),
      type: text(Prisma.sql`t.type_id`),
      project: text(Prisma.sql`t.project_id`),
      folder: text(Prisma.sql`t.node_id`),
      decidedBy: text(Prisma.sql`d.decided_by`),
      decidedAt: ts(Prisma.sql`d.decided_at`),
    },
    cfColumn: Prisma.sql`t.custom_fields`,
    idExpr: Prisma.sql`t.id`,
    systemPredicates: {
      typeId: Prisma.sql`t.type_id`,
      stageId: Prisma.sql`t.stage_id`,
      systemState: Prisma.sql`t.system_state`,
    },
  };
}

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

  /** Фильтры фида поверх видимости — SQL-эквивалент feedFilters того же
   * запроса (роль/стадия/проект/исполнитель/родитель/тип/просрочка/поиск). */
  feedFiltersSql(q: ListTasksQuery, me: string, now: Date): Prisma.Sql[] {
    const and: Prisma.Sql[] = [];
    if (q.role === 'assignee') and.push(Prisma.sql`t.assignee_id = ${me}::uuid`);
    if (q.role === 'creator') and.push(Prisma.sql`t.creator_id = ${me}::uuid`);
    if (q.role === 'coexecutor' || q.role === 'observer') {
      and.push(
        Prisma.sql`EXISTS (
          SELECT 1 FROM task_participants tp
          WHERE tp.task_id = t.id AND tp.user_id = ${me}::uuid AND tp.role = ${q.role}::text
        )`,
      );
    }
    if (q.stageId) and.push(Prisma.sql`t.stage_id = ${q.stageId}::uuid`);
    if (q.stageIds && q.stageIds.length > 0) {
      const stageIdsSql = Prisma.join(
        q.stageIds.map((id) => Prisma.sql`${id}::uuid`),
        ', ',
      );
      and.push(Prisma.sql`t.stage_id IN (${stageIdsSql})`);
    }
    if (q.recentClosedDays) {
      const cutoff = new Date(now.getTime() - q.recentClosedDays * 86_400_000);
      and.push(
        Prisma.sql`(t.system_state <> 'closed' OR t.completed_at >= ${cutoff}::timestamptz)`,
      );
    }
    if (q.projectId) and.push(Prisma.sql`t.project_id = ${q.projectId}::uuid`);
    if (q.nodeId) and.push(Prisma.sql`t.node_id = ${q.nodeId}::uuid`);
    if (q.assigneeId) and.push(Prisma.sql`t.assignee_id = ${q.assigneeId}::uuid`);
    if (q.parentId) and.push(Prisma.sql`t.parent_id = ${q.parentId}::uuid`);
    if (q.typeId) and.push(Prisma.sql`t.type_id = ${q.typeId}::uuid`);
    if (q.overdue) {
      const open = Prisma.join(
        statesOfPhase('open').map((state) => Prisma.sql`${state}::text`),
        ', ',
      );
      and.push(Prisma.sql`(t.deadline < ${now}::timestamptz AND t.system_state IN (${open}))`);
    }
    if (q.search) {
      const needle = `%${escapeLikePattern(q.search)}%`;
      const n = Number(q.search.replace(/^ПП-/i, ''));
      and.push(
        Number.isSafeInteger(n) && n > 0
          ? Prisma.sql`(t.title ILIKE ${needle} OR t.number = ${n}::int)`
          : Prisma.sql`t.title ILIKE ${needle}`,
      );
    }
    return and;
  }

  /** Страница ключей: id + значения сортировок + решение, +1 строка — признак
   * следующей страницы (курсор). Значения сортировок алиасятся s0..sN.
   * PERF-05: `DECIDED_JOIN` подключается до LIMIT только если `decidedBy`/`decidedAt`
   * участвуют в сортировке или фильтре; иначе `decided` догружается одним
   * батч-запросом `DISTINCT ON` только для выбранной страницы (≤51 строк). */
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
        const dt = new Date(cursor.o[0]);
        keyset = Prisma.sql`((t.updated_at < ${dt}::timestamptz) OR (t.updated_at = ${dt}::timestamptz AND t.id < ${cursor.id}::uuid))`;
      } else if (useStage && typeof cursor.o[0] === 'string') {
        keyset = Prisma.sql`((t.stage_order > ${cursor.o[0]}::text) OR (t.stage_order = ${cursor.o[0]}::text AND t.id > ${cursor.id}::uuid))`;
      } else {
        keyset = keysetAfterSql(cursor, sorts, ctx);
      }
    }
    const needsDecidedInQuery =
      sorts.some((s) => s.field === 'decidedBy' || s.field === 'decidedAt') ||
      where.strings.some((part) => part.includes('d.decided_'));
    const extraSortSelect = useActivity
      ? Prisma.sql`, t.updated_at AS s0`
      : useStage
        ? Prisma.sql`, t.stage_order AS s0`
        : sorts.length > 0
          ? Prisma.sql`, ${Prisma.join(
              sorts.map(
                (sort, i) =>
                  Prisma.sql`(${fieldSql(sort.field, ctx).expr}) AS s${Prisma.raw(String(i))}`,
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

  /** Счётчики задач по стадиям (всего и просрочено) по SQL-условию `where` (паритет канбана, #1319). */
  async stageCountsSql(
    where: Prisma.Sql,
    now: Date,
  ): Promise<{
    all: { stageId: string; _count: { _all: number } }[];
    overdue: { stageId: string; _count: { _all: number } }[];
  }> {
    const needsDecided = where.strings.some((part) => part.includes('d.decided_'));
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
    const needsDecided = totals.some(
      (t) => 'field' in t && (t.field === 'decidedBy' || t.field === 'decidedAt'),
    );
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

  /** Группы по всей выборке: ключ, счётчик, агрегаты; порядок — по ключу
   * NULLS LAST (строки идут той же неявной сортировкой первым ключом). */
  async groups(
    where: Prisma.Sql,
    groupField: ListField,
    totals: readonly ListTotal[],
    ctx: ListSqlContext,
  ): Promise<{ key: string | number | null; count: number; totals: unknown[] }[]> {
    const needsDecided =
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

  /** Полные строки страницы по id (гидратация DTO; порядок выравнивает
   * сервис). Include — тот же, что у обычного списка. */
  rowsByIds(ids: readonly string[], viewerId: string): Promise<TaskListRow[]> {
    return this.prisma.task.findMany({
      where: { id: { in: [...ids] } },
      select: taskListSelect(viewerId),
    });
  }

  /** Страница выгрузки CSV (#435): сырые колонки строки + значения
   * сортировок для курсора; та же видимость/фильтр/сортировка, что у списка. */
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
        t.type_id AS "typeId", t.project_id AS "projectId", t.node_id AS "nodeId",
        t.custom_fields AS "customFields", d.decided_by AS "decidedBy", d.decided_at AS "decidedAt"${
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
      SELECT count(*)::int AS count FROM tasks t WHERE ${where}`;
    return Number(rows[0]?.count ?? 0);
  }
}

function aliasAs(expr: Prisma.Sql, alias: string): Prisma.Sql {
  return Prisma.sql`(${expr}) AS ${Prisma.raw(`"${alias}"`)}`;
}
