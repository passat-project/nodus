import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { Prisma } from '../../../generated/prisma/client.js';

/** Потолок активных задач проекта при сборке секции «Только в задачах» (#1794). */
const EXTERNAL_TASKS_LIMIT = 500;

/** Батч-подсчёт активных (незакрытых) видимых актёру задач проекта по списку пользователей (#1794):
 *  используется при выводе предупреждения об удалении участника из закрытого проекта. */
export async function queryActiveTaskCountsByUsers(
  db: Pick<TransactionClient, '$queryRaw'>,
  projectId: string,
  userIds: readonly string[],
  visibilitySql: Prisma.Sql = Prisma.empty,
): Promise<Record<string, number>> {
  if (userIds.length === 0) return {};
  const ids = [...new Set(userIds)];
  const vis = visibilitySql === Prisma.empty ? Prisma.empty : Prisma.sql` AND ${visibilitySql}`;
  const rows = await db.$queryRaw<{ user_id: string; cnt: number }[]>`
    SELECT user_id, COUNT(DISTINCT task_id)::int AS cnt
    FROM (
      SELECT t.id AS task_id, t.creator_id AS user_id
      FROM tasks t
      WHERE t.project_id = ${projectId}::uuid AND t.deleted_at IS NULL
        AND t.system_state <> 'closed' AND t.creator_id = ANY(${ids}::uuid[])${vis}
      UNION ALL
      SELECT t.id AS task_id, t.assignee_id AS user_id
      FROM tasks t
      WHERE t.project_id = ${projectId}::uuid AND t.deleted_at IS NULL
        AND t.system_state <> 'closed' AND t.assignee_id = ANY(${ids}::uuid[])${vis}
      UNION ALL
      SELECT t.id AS task_id, tp.user_id
      FROM task_participants tp
      JOIN tasks t ON t.id = tp.task_id
      WHERE t.project_id = ${projectId}::uuid AND t.deleted_at IS NULL
        AND t.system_state <> 'closed' AND tp.user_id = ANY(${ids}::uuid[])${vis}
    ) u
    GROUP BY user_id
  `;
  const result: Record<string, number> = {};
  for (const row of rows) result[row.user_id] = row.cnt;
  return result;
}

/** Карта активных (незакрытых) задач проекта по прямым участникам (#1794):
 *  сохраняет уведомления по активным задачам при снятии участника из закрытого проекта. */
export async function queryActiveParticipantTaskIds(
  db: Pick<TransactionClient, '$queryRaw'>,
  projectId: string,
  userIds: readonly string[],
): Promise<Map<string, Set<string>>> {
  const byProject = await queryActiveParticipantTaskIdsByProjects(db, [projectId], userIds);
  return byProject.get(projectId) ?? new Map<string, Set<string>>();
}

/** Батч-карта `projectId -> userId -> Set<taskId>` активных задач по массиву закрытых проектов (#1794):
 *  исключает N+1 при массовом отзыве `PROJECT_VIEW_SECRET`. */
export async function queryActiveParticipantTaskIdsByProjects(
  db: Pick<TransactionClient, '$queryRaw'>,
  projectIds: readonly string[],
  userIds: readonly string[],
): Promise<Map<string, Map<string, Set<string>>>> {
  const result = new Map<string, Map<string, Set<string>>>();
  if (projectIds.length === 0 || userIds.length === 0) return result;
  const pIds = [...new Set(projectIds)];
  const uIds = [...new Set(userIds)];
  const rows = await db.$queryRaw<{ project_id: string; user_id: string; task_id: string }[]>`
    SELECT DISTINCT project_id, user_id, task_id
    FROM (
      SELECT project_id, id AS task_id, creator_id AS user_id
      FROM tasks
      WHERE project_id = ANY(${pIds}::uuid[]) AND deleted_at IS NULL
        AND system_state <> 'closed' AND creator_id = ANY(${uIds}::uuid[])
      UNION ALL
      SELECT project_id, id AS task_id, assignee_id AS user_id
      FROM tasks
      WHERE project_id = ANY(${pIds}::uuid[]) AND deleted_at IS NULL
        AND system_state <> 'closed' AND assignee_id = ANY(${uIds}::uuid[])
      UNION ALL
      SELECT t.project_id, t.id AS task_id, tp.user_id
      FROM task_participants tp
      JOIN tasks t ON t.id = tp.task_id
      WHERE t.project_id = ANY(${pIds}::uuid[]) AND t.deleted_at IS NULL
        AND t.system_state <> 'closed' AND tp.user_id = ANY(${uIds}::uuid[])
    ) u
  `;
  for (const row of rows) {
    let byUser = result.get(row.project_id);
    if (!byUser) {
      byUser = new Map<string, Set<string>>();
      result.set(row.project_id, byUser);
    }
    let set = byUser.get(row.user_id);
    if (!set) {
      set = new Set<string>();
      byUser.set(row.user_id, set);
    }
    set.add(row.task_id);
  }
  return result;
}

/** Собирает сотрудников вне `projectMemberIds`, участвующих в активных видимых
 *  актёру задачах закрытого проекта, вместе со списком этих задач (#1794).
 *  Отбор задач с внешними участниками выполняется в SQL ДО `take: EXTERNAL_TASKS_LIMIT`,
 *  чтобы на крупных проектах внутренние задачи не вытесняли внешние. */
export async function queryExternalActiveTaskHolders(
  db: Pick<TransactionClient, 'task'>,
  projectId: string,
  projectMemberIds: readonly string[],
  visibilityWhere: Prisma.TaskWhereInput,
): Promise<{ userId: string; tasks: { id: string; number: number; title: string }[] }[]> {
  const memberIdsList = [...new Set(projectMemberIds)];
  const hasExternalWhere: Prisma.TaskWhereInput | null =
    memberIdsList.length > 0
      ? {
          OR: [
            { creatorId: { notIn: memberIdsList } },
            { assigneeId: { notIn: memberIdsList } },
            { participants: { some: { userId: { notIn: memberIdsList } } } },
          ],
        }
      : null;
  const rows = await db.task.findMany({
    where: {
      AND: [
        { projectId, deletedAt: null, systemState: { not: 'closed' } },
        visibilityWhere,
        ...(hasExternalWhere ? [hasExternalWhere] : []),
      ],
    },
    select: {
      id: true,
      number: true,
      title: true,
      creatorId: true,
      assigneeId: true,
      participants: { select: { userId: true } },
    },
    orderBy: { number: 'desc' },
    take: EXTERNAL_TASKS_LIMIT,
  });
  const memberSet = new Set(memberIdsList);
  const byUser = new Map<string, { id: string; number: number; title: string }[]>();
  for (const row of rows) {
    const taskRef = { id: row.id, number: row.number, title: row.title };
    const people = new Set([
      row.creatorId,
      row.assigneeId,
      ...row.participants.map((p) => p.userId),
    ]);
    for (const userId of people) {
      if (memberSet.has(userId)) continue;
      let list = byUser.get(userId);
      if (!list) {
        list = [];
        byUser.set(userId, list);
      }
      list.push(taskRef);
    }
  }
  return [...byUser.entries()].map(([userId, tasks]) => ({ userId, tasks }));
}
