import { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/** Минимальный клиент Prisma для сырых SELECT-запросов страницы участников и метаданных беседы. */
type RawSqlClient = Pick<TransactionClient, '$queryRaw'>;

/** Параметры keyset-пагинации страницы участников беседы. */
export interface ListMembersPageOpts {
  limit: number;
  cursor?: { rank: number; joinedAt: string; userId: string };
  searchUserIds?: string[];
  /** Явный белый список участников (напр., секция «Уволенные», #1686). */
  includeUserIds?: string[];
  /** Исключённые участники (скрытые уволенные в основном списке, #1686). */
  excludeUserIds?: string[];
}

/** Строка результата keyset-выборки участников беседы с точным курсором времени входа. */
export interface MemberPageRow {
  userId: string;
  role: string;
  joinedAt: Date;
  joinedAtCursor?: string;
}

/**
 * Читает страницу участников беседы (#186): владелец → модераторы → участники,
 * внутри яруса — по времени входа; keyset-курсор `(rank, joined_at, user_id)` с
 * микросекундной точностью `to_char(..., 'US')` (#1753).
 */
export async function queryMembersPage(
  client: RawSqlClient,
  conversationId: string,
  opts: ListMembersPageOpts,
): Promise<MemberPageRow[]> {
  const conditions: Prisma.Sql[] = [Prisma.sql`conversation_id = ${conversationId}::uuid`];
  if (opts.searchUserIds !== undefined) {
    conditions.push(Prisma.sql`user_id = ANY(${opts.searchUserIds}::uuid[])`);
  }
  if (opts.includeUserIds !== undefined) {
    conditions.push(Prisma.sql`user_id = ANY(${opts.includeUserIds}::uuid[])`);
  }
  if (opts.excludeUserIds !== undefined && opts.excludeUserIds.length > 0) {
    conditions.push(Prisma.sql`user_id <> ALL(${opts.excludeUserIds}::uuid[])`);
  }
  if (opts.cursor) {
    // Курсор обязан совпадать с направлением ORDER BY ... ASC (`>`), иначе
    // вторая страница возвращает предыдущие строки.
    conditions.push(Prisma.sql`(
      CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,
      joined_at, user_id
    ) > (
      ${opts.cursor.rank},
      ${opts.cursor.joinedAt}::timestamptz,
      ${opts.cursor.userId}::uuid
    )`);
  }
  return client.$queryRaw<MemberPageRow[]>(Prisma.sql`
    SELECT user_id AS "userId",
           role,
           joined_at AS "joinedAt",
           to_char(joined_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "joinedAtCursor"
    FROM conversation_members
    WHERE ${Prisma.join(conditions, ' AND ')}
    ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, joined_at, user_id
    LIMIT ${opts.limit + 1}
  `);
}

/**
 * Читает метаданные типа, системного ключа, матрицы прав и привязок беседы (`project/task/letter/node`).
 */
export async function queryConversationTypeAndPermissions(
  client: RawSqlClient,
  conversationId: string,
): Promise<{
  id: string;
  type: string;
  title: string | null;
  systemKey: string | null;
  permissions: Prisma.JsonValue;
  projectId: string | null;
  taskId: string | null;
  letterId: string | null;
  nodeId: string | null;
  entityClosed: boolean;
} | null> {
  const rows = await client.$queryRaw<
    {
      id: string;
      type: string;
      title: string | null;
      system_key: string | null;
      permissions: Prisma.JsonValue;
      project_id: string | null;
      task_id: string | null;
      letter_id: string | null;
      node_id: string | null;
      entity_closed: boolean;
    }[]
  >(Prisma.sql`
    SELECT id, type, title, system_key, permissions, project_id, task_id, letter_id, node_id, entity_closed
    FROM conversations
    WHERE id = ${conversationId}::uuid LIMIT 1
  `);
  const row = rows[0];
  return row
    ? {
        id: row.id,
        type: row.type,
        title: row.title,
        systemKey: row.system_key,
        permissions: row.permissions,
        projectId: row.project_id,
        taskId: row.task_id,
        letterId: row.letter_id,
        nodeId: row.node_id,
        entityClosed: row.entity_closed,
      }
    : null;
}
