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

/** Возвращает всех живых потомков задачи в порядке `id ASC` (рекурсивный CTE). */
export async function findLiveTaskDescendants(
  tx: TransactionClient,
  rootId: string,
): Promise<LiveTaskDescendantRow[]> {
  return tx.$queryRaw<LiveTaskDescendantRow[]>(Prisma.sql`
    WITH RECURSIVE sub AS (
      SELECT id, type_id AS "typeId", project_id AS "projectId", node_id AS "nodeId",
             stage_id AS "stageId", creator_id AS "creatorId", assignee_id AS "assigneeId",
             confidential, field_locks AS "fieldLocks"
      FROM tasks WHERE parent_id = ${rootId}::uuid AND deleted_at IS NULL
      UNION
      SELECT t.id, t.type_id AS "typeId", t.project_id AS "projectId", t.node_id AS "nodeId",
             t.stage_id AS "stageId", t.creator_id AS "creatorId", t.assignee_id AS "assigneeId",
             t.confidential, t.field_locks AS "fieldLocks"
      FROM tasks t JOIN sub ON t.parent_id = sub.id
      WHERE t.deleted_at IS NULL
    ) SELECT id, "typeId", "projectId", "nodeId", "stageId", "creatorId", "assigneeId",
             confidential, "fieldLocks"
      FROM sub ORDER BY id ASC`);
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
