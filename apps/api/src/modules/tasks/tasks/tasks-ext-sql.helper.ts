import {
  statesOfPhase,
  type ListSort,
  type ListTasksQuery,
  type ListTotalValue,
  type toListQueryExt,
} from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import {
  buildSmartSearchSql,
  parseTaskNumberQuery,
} from '../../../core/search/smart-search-sql.js';
import { decodeCursor } from '../../../core/pagination/cursor.util.js';
import { extCursorSchema, validateExtCursor } from '../../../core/lists/list-ext-cursor.js';
import type { ListExtCursor, ListSqlContext } from '../../../core/lists/list-ext-sql.js';

/**
 * «Кто решил/когда» (#435): последнее решение человека по журналу переходов.
 * LATERAL — один визит на строку страницы.
 */
export const DECIDED_JOIN = Prisma.sql`
  LEFT JOIN LATERAL (
    SELECT tr.actor_id AS decided_by, tr.created_at AS decided_at
    FROM transition_records tr
    WHERE tr.entity_kind = 'task' AND tr.entity_id = t.id AND tr.actor_id IS NOT NULL
    ORDER BY tr.created_at DESC, tr.id DESC
    LIMIT 1
  ) d ON true`;

/**
 * SQL-контекст задач для билдеров core/lists: системные поля tasks (+ d.* —
 * колонки решения из DECIDED_JOIN), атрибуты — t.custom_fields.
 * При непустом `hiddenProjectIds` поля `project` и `folder` маскируются в NULL
 * для задач скрытых закрытых проектов (#1794), исключая утечку UUID папок в group/filter.
 */
export function taskListSqlContext(
  defs: ListSqlContext['defs'],
  hiddenProjectIds: readonly string[] = [],
): ListSqlContext {
  const ts = (expr: Prisma.Sql) => ({ expr, cast: 'timestamptz' as const });
  const text = (expr: Prisma.Sql) => ({ expr, cast: 'text' as const });
  const uuid = (expr: Prisma.Sql) => ({ expr, cast: 'uuid' as const });
  const projectExpr =
    hiddenProjectIds.length > 0
      ? Prisma.sql`CASE WHEN t.project_id = ANY(${[...hiddenProjectIds]}::uuid[]) THEN NULL ELSE t.project_id END`
      : Prisma.sql`t.project_id`;
  const folderExpr =
    hiddenProjectIds.length > 0
      ? Prisma.sql`CASE WHEN t.project_id = ANY(${[...hiddenProjectIds]}::uuid[]) THEN NULL ELSE t.node_id END`
      : Prisma.sql`t.node_id`;
  return {
    entity: 'task',
    defs,
    systemExpr: {
      number: { expr: Prisma.sql`t.number`, cast: 'numeric' },
      title: text(Prisma.sql`t.title`),
      stage: uuid(Prisma.sql`t.stage_id`),
      deadline: ts(Prisma.sql`t.deadline`),
      createdAt: ts(Prisma.sql`t.created_at`),
      assignee: uuid(Prisma.sql`t.assignee_id`),
      creator: uuid(Prisma.sql`t.creator_id`),
      type: uuid(Prisma.sql`t.type_id`),
      project: uuid(projectExpr),
      folder: uuid(folderExpr),
      decidedBy: uuid(Prisma.sql`d.decided_by`),
      decidedAt: ts(Prisma.sql`d.decided_at`),
      systemState: text(Prisma.sql`t.system_state`),
      completedAt: ts(Prisma.sql`t.completed_at`),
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

/** Фильтры фида задач поверх видимости — SQL-эквивалент `feedFilters`. */
export function buildTaskFeedFiltersSql(
  q: ListTasksQuery,
  me: string,
  now: Date,
  hiddenProjectIds: readonly string[] = [],
): Prisma.Sql[] {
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
    and.push(Prisma.sql`(t.system_state <> 'closed' OR t.completed_at >= ${cutoff}::timestamptz)`);
  }
  if (q.projectId) {
    and.push(
      hiddenProjectIds.length > 0
        ? Prisma.sql`(CASE WHEN t.project_id = ANY(${[...hiddenProjectIds]}::uuid[]) THEN NULL ELSE t.project_id END) = ${q.projectId}::uuid`
        : Prisma.sql`t.project_id = ${q.projectId}::uuid`,
    );
  }
  if (q.nodeId) {
    and.push(
      hiddenProjectIds.length > 0
        ? Prisma.sql`(CASE WHEN t.project_id = ANY(${[...hiddenProjectIds]}::uuid[]) THEN NULL ELSE t.node_id END) = ${q.nodeId}::uuid`
        : Prisma.sql`t.node_id = ${q.nodeId}::uuid`,
    );
  }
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
    and.push(buildTaskSearchSql(q.search));
  }
  return and;
}

/**
 * Параметризованный SQL-предикат умного поиска задач по названию и номеру (`ПП-N` / `N`).
 * Общий для ext-списка и CSV-выгрузки, чтобы выгрузка 1:1 совпадала с выдачей на экране (#1964, #1970).
 */
export function buildTaskSearchSql(search: string): Prisma.Sql {
  const n = parseTaskNumberQuery(search);
  return buildSmartSearchSql(search, [{ expr: Prisma.sql`t.title`, compact: true }], {
    extraWholeQueryPredicate: n !== null ? Prisma.sql`t.number = ${n}::int` : null,
  });
}

/** Оборачивает SQL-выражение в скобки с алиасом. */
export function aliasAs(expr: Prisma.Sql, alias: string): Prisma.Sql {
  return Prisma.sql`(${expr}) AS ${Prisma.raw(`"${alias}"`)}`;
}

/** Проверяет, ссылается ли SQL-условие `where` на колонки решения `d.decided_*` из `DECIDED_JOIN`. */
export function whereNeedsDecided(where: Prisma.Sql): boolean {
  return where.strings.some((part) => part.includes('d.decided_'));
}

/** SQL-условие просроченных задач текущего пользователя (1:1 с `counters.overdue`). */
export function buildMyOverdueTasksSql(userId: string, now: Date): Prisma.Sql {
  return Prisma.sql`(
    t.system_state IN ('backlog', 'active', 'paused')
    AND t.deadline IS NOT NULL
    AND t.deadline < ${now}
    AND (
      t.assignee_id = ${userId}::uuid
      OR t.creator_id = ${userId}::uuid
      OR EXISTS (
        SELECT 1 FROM task_participants tp
        WHERE tp.task_id = t.id AND tp.user_id = ${userId}::uuid AND tp.role = 'coexecutor'
      )
      OR EXISTS (
        SELECT 1 FROM task_action_holders h
        WHERE h.task_id = t.id AND h.user_id = ${userId}::uuid
      )
    )
  )`;
}

/** Значение итога в DTO: float8/int — числа, текст/момент — строкой, null — null. */
export function normalizeTaskTotalValue(raw: unknown): ListTotalValue['value'] {
  if (raw === null || raw === undefined) return null;
  if (raw instanceof Date) return raw.toISOString();
  if (typeof raw === 'number' || typeof raw === 'string') return raw;
  return String(raw);
}

/** Вычисляет порядок сортировки и валидирует курсор расширенного списка задач (C5 #1319). */
export function resolveTaskExtOrderAndCursor(
  q: ListTasksQuery,
  ext: ReturnType<typeof toListQueryExt>,
  ctx: ListSqlContext,
): {
  defaultOrder: 'activity' | 'stage' | undefined;
  sorts: ListSort[];
  cursor: ListExtCursor | undefined;
} {
  const isKanbanFeed = Boolean(q.stageId || (q.stageIds && q.stageIds.length > 0));
  const defaultOrder: 'activity' | 'stage' | undefined =
    ext.sort.length === 0 && !ext.group && isKanbanFeed
      ? q.mode !== undefined
        ? 'activity'
        : 'stage'
      : undefined;
  const baseSorts: ListSort[] =
    ext.sort.length > 0
      ? ext.sort
      : !ext.group && !isKanbanFeed
        ? [{ field: 'number', dir: 'desc' }]
        : [];
  const sorts: ListSort[] = ext.group
    ? [{ field: ext.group.field, dir: 'asc' }, ...baseSorts]
    : baseSorts;
  const cursor = q.cursor ? (decodeCursor(q.cursor, extCursorSchema) as ListExtCursor) : undefined;
  if (cursor) {
    const defaultCasts =
      defaultOrder === 'activity'
        ? (['timestamptz'] as const)
        : defaultOrder === 'stage'
          ? (['text'] as const)
          : ([] as const);
    validateExtCursor(cursor, defaultOrder ? [] : sorts, ctx, defaultCasts);
  }
  return { defaultOrder, sorts, cursor };
}
