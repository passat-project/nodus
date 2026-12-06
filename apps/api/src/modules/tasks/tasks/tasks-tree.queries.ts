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
