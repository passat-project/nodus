import { Prisma } from '../../../generated/prisma/client.js';
import { UNREAD_BUCKETS_LATERAL } from '../conversations/conversations-list.select.js';
import type { ProjectFeedCandidateRow } from './project-feed.repository.js';

/** Минимальный клиент для выполнения параметризованного raw SQL. */
interface RawQueryClient {
  $queryRaw<T>(query: Prisma.Sql): Promise<T>;
}

/**
 * SQL-условие принадлежности беседы пулу «Без проекта» (внепроектные и сторонние наблюдатели, #1510).
 * Исключает задачи скрытых секретных проектов (`hiddenTaskProjectIds`);
 * при `null` (порт `ProjectReader` недоступен) действует fail-closed — исключает любые проектные задачи.
 */
export function noProjectPoolSql(
  memberProjectIds: readonly string[],
  hiddenTaskProjectIds: readonly string[] | null = [],
): Prisma.Sql {
  const parts: Prisma.Sql[] = [Prisma.sql`c.type IN ('task', 'letter')`];
  if (memberProjectIds.length > 0) {
    parts.push(
      Prisma.sql`(c.project_id IS NULL OR NOT (c.project_id = ANY(${[...memberProjectIds]}::uuid[])))`,
    );
  }
  if (hiddenTaskProjectIds === null) {
    parts.push(Prisma.sql`NOT (c.type = 'task' AND c.project_id IS NOT NULL)`);
  } else if (hiddenTaskProjectIds.length > 0) {
    parts.push(
      Prisma.sql`(c.type <> 'task' OR c.project_id IS NULL OR NOT (c.project_id = ANY(${[...hiddenTaskProjectIds]}::uuid[])))`,
    );
  }
  return Prisma.join(parts, ' AND ');
}

/**
 * Хронологические кандидаты «Ленты» виртуального пространства «Без проекта» (`at DESC`, #1510).
 * Вынесено из `project-space-entities.repository.ts` для соблюдения лимита строк I5.
 */
export async function queryNoProjectFeedCandidates(
  prisma: RawQueryClient,
  params: {
    userId: string;
    memberProjectIds: readonly string[];
    hiddenTaskProjectIds?: readonly string[] | null;
    limit: number;
    cursor?: { at: string; id: string };
  },
): Promise<Array<ProjectFeedCandidateRow & { projectId: string | null }>> {
  const pool = noProjectPoolSql(params.memberProjectIds, params.hiddenTaskProjectIds);
  const cursorWhere = params.cursor
    ? Prisma.sql`AND (st.last_at, c.id) < (${params.cursor.at}::timestamptz, ${params.cursor.id}::uuid)`
    : Prisma.empty;
  const rows = await prisma.$queryRaw<
    Array<{
      id: string;
      kind: 'task' | 'letter';
      conversation_id: string;
      project_id: string | null;
      task_id: string | null;
      letter_id: string | null;
      entity_closed: boolean;
      at: Date;
      total_replies_count: number;
      following: boolean;
      unread_urgent: number;
      unread_important: number;
      unread_normal: number;
      unread_quiet: number;
    }>
  >(Prisma.sql`
    SELECT
      c.id AS id,
      c.type AS kind,
      c.id AS conversation_id,
      c.project_id,
      c.task_id,
      c.letter_id,
      c.entity_closed,
      st.last_at AS at,
      st.msg_count::int AS total_replies_count,
      cm.following,
      COALESCE(ub.unread_urgent, 0)::int AS unread_urgent,
      COALESCE(ub.unread_important, 0)::int AS unread_important,
      COALESCE(ub.unread_normal, 0)::int AS unread_normal,
      COALESCE(ub.unread_quiet, 0)::int AS unread_quiet
    FROM conversation_members cm
    JOIN conversations c ON c.id = cm.conversation_id
    JOIN LATERAL (
      SELECT COUNT(*)::int AS msg_count, MAX(m.created_at) AS last_at
      FROM messages m
      WHERE m.conversation_id = c.id
        AND m.kind IN ('text', 'poll')
        AND m.deleted_at IS NULL
        AND NOT m.obliterated
    ) st ON st.msg_count > 0
    ${UNREAD_BUCKETS_LATERAL(params.userId)}
    WHERE cm.user_id = ${params.userId}::uuid
      AND NOT cm.hidden
      AND ${pool}
      ${cursorWhere}
    ORDER BY st.last_at DESC, c.id DESC
    LIMIT ${params.limit + 1}
  `);

  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    conversationId: r.conversation_id,
    projectId: r.project_id,
    rootMessageId: null,
    rootSeq: null,
    taskId: r.task_id,
    letterId: r.letter_id,
    nodeId: null,
    entityClosed: r.entity_closed,
    at: r.at,
    totalRepliesCount: r.total_replies_count,
    isMember: true,
    following: r.following,
    unread: {
      urgent: r.unread_urgent,
      important: r.unread_important,
      normal: r.unread_normal,
      quiet: r.unread_quiet,
    },
  }));
}
