import type { AuthUser, FilterOp, TaskStagesQuery } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { expandActorIds, type FilterSqlSpec } from '../../../core/lists/filter-tree-sql.js';
import type { ListCfDef, StageFlagIndex } from '../../../core/lists/list-ext-sql.js';
import { visibleTasksSql, type Viewer } from '../access/task-visibility.js';

/**
 * Единая SQL-спецификация универсального фильтра `FilterGroup` для Задач (#1319).
 * Используется одинаково в `TasksExtService.list`, `TasksQueryService.stages`
 * (паритет счётчиков канбана, I-F6) и `TaskListExportSource` (CSV-выгрузка).
 */
export function taskFilterSqlSpec(
  defs: ReadonlyMap<string, ListCfDef>,
  stages: StageFlagIndex,
  hiddenProjectIds: readonly string[] = [],
): FilterSqlSpec {
  const projectExpr =
    hiddenProjectIds.length > 0
      ? Prisma.sql`CASE WHEN t.project_id = ANY(${[...hiddenProjectIds]}::uuid[]) THEN NULL ELSE t.project_id END`
      : Prisma.sql`t.project_id`;
  const folderExpr =
    hiddenProjectIds.length > 0
      ? Prisma.sql`CASE WHEN t.project_id = ANY(${[...hiddenProjectIds]}::uuid[]) THEN NULL ELSE t.node_id END`
      : Prisma.sql`t.node_id`;
  return {
    cfColumn: Prisma.sql`t.custom_fields`,
    defs,
    ...(hiddenProjectIds.length > 0 ? { hiddenProjectIds } : {}),
    fields: {
      number: { kind: 'numeric', expr: Prisma.sql`t.number` },
      title: { kind: 'text', expr: Prisma.sql`t.title` },
      stage: { kind: 'uuid', expr: Prisma.sql`t.stage_id` },
      deadline: { kind: 'timestamptz', expr: Prisma.sql`t.deadline` },
      createdAt: { kind: 'timestamptz', expr: Prisma.sql`t.created_at` },
      completedAt: { kind: 'timestamptz', expr: Prisma.sql`t.completed_at` },
      systemState: { kind: 'enum', expr: Prisma.sql`t.system_state` },
      priority: { kind: 'enum', expr: Prisma.sql`t.priority` },
      assignee: { kind: 'actor', expr: Prisma.sql`t.assignee_id` },
      creator: { kind: 'actor', expr: Prisma.sql`t.creator_id` },
      type: { kind: 'uuid', expr: Prisma.sql`t.type_id` },
      project: { kind: 'uuid', expr: projectExpr },
      folder: { kind: 'uuid', expr: folderExpr },
      decidedBy: { kind: 'actor', expr: Prisma.sql`d.decided_by` },
      decidedAt: { kind: 'timestamptz', expr: Prisma.sql`d.decided_at` },
      coexecutor: {
        kind: 'custom_sql',
        build: (op, value, resolved) => participantRoleSql('coexecutor', op, value, resolved),
      },
      observer: {
        kind: 'custom_sql',
        build: (op, value, resolved) => participantRoleSql('observer', op, value, resolved),
      },
      awaiting: {
        kind: 'custom_sql',
        build: (op, value, resolved) => awaitingHoldersSql(op, value, resolved),
      },
      outcome: {
        kind: 'custom_sql',
        build: (op, value) => outcomeSql(op, value, stages),
      },
      resultIssued: {
        kind: 'custom_sql',
        build: (op, value) => resultIssuedSql(op, value, stages),
      },
    },
  };
}

/** SQL-условие по участникам задачи (`coexecutor` / `observer`) с поддержкой `ActorToken`. */
function participantRoleSql(
  role: 'coexecutor' | 'observer',
  op: FilterOp,
  value: unknown,
  resolved: Parameters<typeof expandActorIds>[1],
): Prisma.Sql {
  if (op === 'empty') {
    return Prisma.sql`NOT EXISTS (
      SELECT 1 FROM task_participants tp WHERE tp.task_id = t.id AND tp.role = ${role}::text
    )`;
  }
  if (op === 'not_empty') {
    return Prisma.sql`EXISTS (
      SELECT 1 FROM task_participants tp WHERE tp.task_id = t.id AND tp.role = ${role}::text
    )`;
  }
  if (op !== 'eq' && op !== 'in' && op !== 'ne' && op !== 'not_in') {
    return Prisma.sql`false`;
  }
  const ids = expandActorIds(value, resolved, false, role);
  if (op === 'eq' || op === 'in') {
    if (ids.length === 0) return Prisma.sql`false`;
    return Prisma.sql`EXISTS (
      SELECT 1 FROM task_participants tp
      WHERE tp.task_id = t.id AND tp.role = ${role}::text AND tp.user_id = ANY(${ids}::uuid[])
    )`;
  }
  if (ids.length === 0) return Prisma.sql`true`;
  return Prisma.sql`NOT EXISTS (
    SELECT 1 FROM task_participants tp
    WHERE tp.task_id = t.id AND tp.role = ${role}::text AND tp.user_id = ANY(${ids}::uuid[])
  )`;
}

/**
 * SQL-условие по ожидающим решения (`task_action_holders`) с поддержкой `ActorToken` (#2018).
 * Закрытые задачи (`t.system_state = 'closed'`) считаются без ожидающих — синхронно с
 * `buildTaskAwaiting` и CSV-экспортом.
 */
function awaitingHoldersSql(
  op: FilterOp,
  value: unknown,
  resolved: Parameters<typeof expandActorIds>[1],
): Prisma.Sql {
  if (op === 'empty') {
    return Prisma.sql`(t.system_state = 'closed' OR NOT EXISTS (
      SELECT 1 FROM task_action_holders h WHERE h.task_id = t.id
    ))`;
  }
  if (op === 'not_empty') {
    return Prisma.sql`(t.system_state <> 'closed' AND EXISTS (
      SELECT 1 FROM task_action_holders h WHERE h.task_id = t.id
    ))`;
  }
  if (op !== 'eq' && op !== 'in' && op !== 'ne' && op !== 'not_in') {
    return Prisma.sql`false`;
  }
  const ids = expandActorIds(value, resolved, false, 'awaiting');
  if (op === 'eq' || op === 'in') {
    if (ids.length === 0) return Prisma.sql`false`;
    return Prisma.sql`(t.system_state <> 'closed' AND EXISTS (
      SELECT 1 FROM task_action_holders h
      WHERE h.task_id = t.id AND h.user_id = ANY(${ids}::uuid[])
    ))`;
  }
  if (ids.length === 0) return Prisma.sql`true`;
  return Prisma.sql`(t.system_state = 'closed' OR NOT EXISTS (
    SELECT 1 FROM task_action_holders h
    WHERE h.task_id = t.id AND h.user_id = ANY(${ids}::uuid[])
  ))`;
}

/** SQL-условие по итогу закрытой задачи (`outcome` из индекса стадий). */
function outcomeSql(op: FilterOp, value: unknown, stages: StageFlagIndex): Prisma.Sql {
  const outcomes =
    typeof value === 'string'
      ? [value]
      : Array.isArray(value)
        ? value.filter((v): v is string => typeof v === 'string')
        : [];
  const stageIds = outcomes.flatMap((o) => [...(stages.outcomeStages.get(o) ?? [])]);
  if (op === 'empty') {
    return Prisma.sql`(t.system_state <> 'closed')`;
  }
  if (op === 'not_empty') {
    return Prisma.sql`(t.system_state = 'closed')`;
  }
  if (op === 'eq' || op === 'in') {
    if (stageIds.length === 0) return Prisma.sql`false`;
    return Prisma.sql`(t.stage_id = ANY(${stageIds}::uuid[]))`;
  }
  if (op === 'ne' || op === 'not_in') {
    if (stageIds.length === 0) return Prisma.sql`true`;
    return Prisma.sql`(NOT (t.stage_id = ANY(${stageIds}::uuid[])))`;
  }
  return Prisma.sql`false`;
}

/** SQL-условие «Результат выдан» (стадии из `StageFlagIndex.issuedStageIds`). */
function resultIssuedSql(op: FilterOp, value: unknown, stages: StageFlagIndex): Prisma.Sql {
  const issued = [...stages.issuedStageIds];
  const hit =
    issued.length > 0 ? Prisma.sql`(t.stage_id = ANY(${issued}::uuid[]))` : Prisma.sql`false`;
  if (op === 'empty') return Prisma.sql`(NOT ${hit})`;
  if (op === 'not_empty') return hit;
  const want = value !== false;
  if (op === 'eq') return want ? hit : Prisma.sql`(NOT ${hit})`;
  if (op === 'ne') return want ? Prisma.sql`(NOT ${hit})` : hit;
  return Prisma.sql`false`;
}

/** Базовые SQL-условия `GET /tasks/stages` (видимость + режим + роль + тип/проект/срез) для стыковки с `filterTreeSql`. */
export function taskStagesBaseWhereSql(
  user: AuthUser,
  viewer: Viewer,
  q: TaskStagesQuery,
  now: Date,
  unreadTaskIds?: readonly string[],
): Prisma.Sql[] {
  const isMyActions = q.mode === 'my_actions';
  const isMyUnread = q.mode === 'my_unread';
  const isMyOverdue = q.mode === 'my_overdue';
  const includeHolders = q.mode === 'all_mine' && !q.role;
  const scope: 'mine' | 'all' =
    isMyActions || isMyUnread || isMyOverdue || q.mode === 'all' || q.role === 'decider'
      ? 'all'
      : q.mode === 'all_mine'
        ? 'mine'
        : q.scope;
  const parts: Prisma.Sql[] = [
    includeHolders
      ? Prisma.sql`((${visibleTasksSql(viewer, 'mine')}) OR ((${visibleTasksSql(viewer, 'all')}) AND EXISTS (
          SELECT 1 FROM task_action_holders h WHERE h.task_id = t.id AND h.user_id = ${user.id}::uuid
        )))`
      : visibleTasksSql(viewer, scope),
  ];
  if (isMyActions) {
    parts.push(
      Prisma.sql`EXISTS (SELECT 1 FROM task_action_holders h WHERE h.task_id = t.id AND h.user_id = ${user.id}::uuid)`,
    );
  }
  if (isMyUnread) {
    const ids = unreadTaskIds ?? [];
    parts.push(
      ids.length === 0
        ? Prisma.sql`FALSE`
        : Prisma.sql`(t.system_state <> 'closed' AND t.id = ANY(${[...ids]}::uuid[]))`,
    );
  }
  if (isMyOverdue) {
    parts.push(
      Prisma.sql`(t.system_state IN ('backlog','active','paused') AND t.deadline IS NOT NULL AND t.deadline < ${now}::timestamptz AND (t.assignee_id = ${user.id}::uuid OR t.creator_id = ${user.id}::uuid OR EXISTS (SELECT 1 FROM task_participants tp WHERE tp.task_id = t.id AND tp.user_id = ${user.id}::uuid AND tp.role = 'coexecutor') OR EXISTS (SELECT 1 FROM task_action_holders h WHERE h.task_id = t.id AND h.user_id = ${user.id}::uuid)))`,
    );
  }
  if (q.role === 'decider') {
    const deciderIds = viewer.deciderTaskIds ?? [];
    parts.push(
      deciderIds.length === 0 ? Prisma.sql`FALSE` : Prisma.sql`(t.id = ANY(${deciderIds}::uuid[]))`,
    );
  } else if (q.role === 'assignee') {
    parts.push(Prisma.sql`t.assignee_id = ${user.id}::uuid`);
  } else if (q.role === 'creator') {
    parts.push(Prisma.sql`t.creator_id = ${user.id}::uuid`);
  } else if (q.role === 'coexecutor' || q.role === 'observer') {
    parts.push(
      Prisma.sql`EXISTS (SELECT 1 FROM task_participants tp WHERE tp.task_id = t.id AND tp.user_id = ${user.id}::uuid AND tp.role = ${q.role}::text)`,
    );
  }
  if (q.typeId) parts.push(Prisma.sql`t.type_id = ${q.typeId}::uuid`);
  if (q.projectId) {
    parts.push(
      viewer.hiddenProjectIds.includes(q.projectId)
        ? Prisma.sql`FALSE`
        : Prisma.sql`t.project_id = ${q.projectId}::uuid`,
    );
  }
  if (q.recentClosedDays) {
    const cutoff = new Date(now.getTime() - q.recentClosedDays * 86_400_000);
    parts.push(
      Prisma.sql`(t.system_state <> 'closed' OR t.completed_at >= ${cutoff}::timestamptz)`,
    );
  }
  return parts;
}
