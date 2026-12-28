import { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/** Строка живого потомка задачи для каскадного переноса папки (#557). */
export interface LiveTaskDescendantRow {
  id: string;
  typeId: string;
  projectId: string | null;
  nodeId: string | null;
  stageId: string;
  creatorId: string;
  assigneeId: string;
  confidential: boolean;
  fieldLocks: unknown;
}

/** Верхний лимит глубины дерева для рекурсивных CTE переноса ветки (#1965). */
const MAX_TREE_DEPTH = 100;

/** Возвращает всех живых потомков задачи в порядке `id ASC` (рекурсивный CTE с лимитом глубины и опциональным `LIMIT`). */
export async function findLiveTaskDescendants(
  tx: TransactionClient,
  rootId: string,
  limit?: number,
): Promise<LiveTaskDescendantRow[]> {
  const limitClause = limit !== undefined ? Prisma.sql`LIMIT ${limit}` : Prisma.empty;
  return tx.$queryRaw<LiveTaskDescendantRow[]>(Prisma.sql`
    WITH RECURSIVE sub AS (
      SELECT id, type_id AS "typeId", project_id AS "projectId", node_id AS "nodeId",
             stage_id AS "stageId", creator_id AS "creatorId", assignee_id AS "assigneeId",
             confidential, field_locks AS "fieldLocks", 1 AS depth
      FROM tasks WHERE parent_id = ${rootId}::uuid AND deleted_at IS NULL
      UNION
      SELECT t.id, t.type_id AS "typeId", t.project_id AS "projectId", t.node_id AS "nodeId",
             t.stage_id AS "stageId", t.creator_id AS "creatorId", t.assignee_id AS "assigneeId",
             t.confidential, t.field_locks AS "fieldLocks", sub.depth + 1
      FROM tasks t JOIN sub ON t.parent_id = sub.id
      WHERE t.deleted_at IS NULL AND sub.depth < ${MAX_TREE_DEPTH}
    ) SELECT DISTINCT id, "typeId", "projectId", "nodeId", "stageId", "creatorId", "assigneeId",
             confidential, "fieldLocks"
      FROM sub ORDER BY id ASC ${limitClause}`);
}

/** Блокирует набор задач `FOR UPDATE` в каноническом порядке `id ASC` (защита от дедлоков). */
export async function lockTasksMany(tx: TransactionClient, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const sorted = [...new Set(ids)].sort();
  await tx.$queryRaw(Prisma.sql`
    SELECT id FROM tasks WHERE id = ANY(${sorted}::uuid[]) ORDER BY id ASC FOR UPDATE`);
}

/** Ближайший живой предок задачи (мягко удалённые звенья пропускаются); нет — null. */
export async function queryLiveAncestorId(
  tx: TransactionClient,
  taskId: string,
): Promise<string | null> {
  const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
    WITH RECURSIVE up AS (
      SELECT p.id, p.parent_id, p.deleted_at, 1 AS depth
        FROM tasks t JOIN tasks p ON p.id = t.parent_id WHERE t.id = ${taskId}::uuid
      UNION ALL
      SELECT p.id, p.parent_id, p.deleted_at, up.depth + 1
        FROM tasks p JOIN up ON p.id = up.parent_id
        WHERE up.deleted_at IS NOT NULL AND up.depth < 1000
    ) SELECT id FROM up WHERE deleted_at IS NULL ORDER BY depth LIMIT 1`);
  return rows[0]?.id ?? null;
}

/** Предок ли candidate задачи ancestorId (защита от цикла родителя). */
export async function queryIsDescendant(
  tx: TransactionClient,
  ancestorId: string,
  candidateId: string,
): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
    WITH RECURSIVE sub AS (
      SELECT id FROM tasks WHERE parent_id = ${ancestorId}::uuid
      UNION SELECT t.id FROM tasks t JOIN sub ON t.parent_id = sub.id
    ) SELECT id FROM sub WHERE id = ${candidateId}::uuid LIMIT 1`);
  return rows.length > 0;
}

/** Массово обновляет `project_id` и `node_id` у набора подзадач (перенос ветки, #1965). */
export async function updateTasksPlaceBulk(
  tx: TransactionClient,
  ids: readonly string[],
  projectId: string | null,
  nodeId: string | null,
): Promise<void> {
  if (ids.length === 0) return;
  await tx.task.updateMany({ where: { id: { in: [...ids] } }, data: { projectId, nodeId } });
}

/** Батч-обновление `time_entries.project_id` у перенесённых подзадач без N+1 (#1965). */
export async function syncTimeEntriesProjectMany(
  tx: TransactionClient,
  taskIds: readonly string[],
  projectId: string | null,
): Promise<void> {
  if (taskIds.length === 0) return;
  await tx.timeEntry.updateMany({ where: { taskId: { in: [...taskIds] } }, data: { projectId } });
}

/** Батч-чтение участников (`userId`) по набору задач для проверки состава закрытого проекта (#1965). */
export async function queryParticipantsByTaskIds(
  tx: TransactionClient,
  ids: readonly string[],
): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  if (ids.length === 0) return map;
  const rows = await tx.taskParticipant.findMany({
    where: { taskId: { in: [...ids] } },
    select: { taskId: true, userId: true },
  });
  for (const row of rows) {
    const list = map.get(row.taskId) ?? [];
    list.push(row.userId);
    map.set(row.taskId, list);
  }
  return map;
}

/** Уникальные `projectId` живого поддерева задачи (для предварительной блокировки проектов, #1965). */
export async function querySubtreeProjectIds(
  client: Pick<TransactionClient, '$queryRaw'>,
  rootId: string,
): Promise<string[]> {
  const rows = await client.$queryRaw<{ project_id: string }[]>(Prisma.sql`
    WITH RECURSIVE tree AS (
      SELECT id, project_id, 0 AS depth FROM tasks WHERE id = ${rootId}::uuid AND deleted_at IS NULL
      UNION
      SELECT t.id, t.project_id, tree.depth + 1
      FROM tasks t JOIN tree ON t.parent_id = tree.id
      WHERE t.deleted_at IS NULL AND tree.depth < ${MAX_TREE_DEPTH}
    ) SELECT DISTINCT project_id FROM tree WHERE project_id IS NOT NULL`);
  return rows.map((r) => r.project_id);
}

/** Видимые краткие ссылки `{ id, number, title }` для безопасного обогащения истории (#1965). */
export function queryVisibleRefsAmong(
  client: Pick<TransactionClient, 'task'>,
  ids: string[],
  visible: Prisma.TaskWhereInput,
): Promise<{ id: string; number: number; title: string }[]> {
  if (ids.length === 0) return Promise.resolve([]);
  return client.task.findMany({
    where: { AND: [{ id: { in: ids } }, visible] },
    select: { id: true, number: true, title: true },
  });
}
