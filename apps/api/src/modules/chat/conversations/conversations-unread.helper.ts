import { EMPTY_UNREAD_BUCKETS, type ChatUnreadSummary, type UnreadBuckets } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import {
  buildExcludeDirectDeactivatedSql,
  NOT_CLOSED_ENTITY_QUIET_SQL,
  UNREAD_BUCKETS_LATERAL,
} from './conversations-list.select.js';

/** Минимальный клиент Prisma для сырых SELECT-запросов непрочитанных. */
type RawSqlClient = Pick<TransactionClient, '$queryRaw'>;

/**
 * SQL-запросы 4-бакетных непрочитанных (`urgent/important/normal/quiet`) по
 * двум непересекающимся вкладкам мессенджера (`chats` и `projects`) и по одной беседе
 * (#456, #1510, вынесено из `ConversationsRepository`, I5).
 * Инвариант: `chats + projects === total` (0 дублей, включая «Без проекта» в `projects`).
 */
export async function queryUnreadSummaryForUser(
  prisma: RawSqlClient,
  userId: string,
  deactivatedUserIds: readonly string[] = [],
): Promise<ChatUnreadSummary> {
  type SummarySqlRow = Record<
    `${'chats' | 'projects' | 'total'}_${'urgent' | 'important' | 'normal' | 'quiet'}`,
    number
  >;
  const chatsFilter = Prisma.sql`(c.type IN ('direct', 'group') OR (c.type = 'project_channel' AND c.project_id IS NULL))`;
  const projectsFilter = Prisma.sql`NOT ${chatsFilter}`;
  const excludeDeactivatedDirect = buildExcludeDirectDeactivatedSql(userId, deactivatedUserIds);
  const deactivatedWhere = excludeDeactivatedDirect
    ? Prisma.sql`AND ${excludeDeactivatedDirect}`
    : Prisma.empty;
  const rows = await prisma.$queryRaw<SummarySqlRow[]>(Prisma.sql`
    SELECT
      COALESCE(SUM(ub.unread_urgent) FILTER (WHERE ${chatsFilter}), 0)::int AS chats_urgent,
      COALESCE(SUM(ub.unread_important) FILTER (WHERE ${chatsFilter}), 0)::int AS chats_important,
      COALESCE(SUM(ub.unread_normal) FILTER (WHERE ${chatsFilter}), 0)::int AS chats_normal,
      COALESCE(SUM(ub.unread_quiet) FILTER (WHERE ${chatsFilter} AND ${NOT_CLOSED_ENTITY_QUIET_SQL}), 0)::int AS chats_quiet,
      COALESCE(SUM(ub.unread_urgent) FILTER (WHERE ${projectsFilter}), 0)::int AS projects_urgent,
      COALESCE(SUM(ub.unread_important) FILTER (WHERE ${projectsFilter}), 0)::int AS projects_important,
      COALESCE(SUM(ub.unread_normal) FILTER (WHERE ${projectsFilter}), 0)::int AS projects_normal,
      COALESCE(SUM(ub.unread_quiet) FILTER (WHERE ${projectsFilter} AND ${NOT_CLOSED_ENTITY_QUIET_SQL}), 0)::int AS projects_quiet,
      COALESCE(SUM(ub.unread_urgent), 0)::int AS total_urgent,
      COALESCE(SUM(ub.unread_important), 0)::int AS total_important,
      COALESCE(SUM(ub.unread_normal), 0)::int AS total_normal,
      COALESCE(SUM(ub.unread_quiet) FILTER (WHERE ${NOT_CLOSED_ENTITY_QUIET_SQL}), 0)::int AS total_quiet
    FROM conversation_members cm
    JOIN conversations c ON c.id = cm.conversation_id
    ${UNREAD_BUCKETS_LATERAL(userId)}
    WHERE cm.user_id = ${userId}::uuid
      AND cm.hidden = false
      ${deactivatedWhere}
  `);
  const r = rows[0];
  if (!r) {
    return {
      chats: { ...EMPTY_UNREAD_BUCKETS },
      projects: { ...EMPTY_UNREAD_BUCKETS },
      total: { ...EMPTY_UNREAD_BUCKETS },
    };
  }
  const pick = (p: 'chats' | 'projects' | 'total'): UnreadBuckets => ({
    urgent: r[`${p}_urgent`],
    important: r[`${p}_important`],
    normal: r[`${p}_normal`],
    quiet: r[`${p}_quiet`],
  });
  return {
    chats: pick('chats'),
    projects: pick('projects'),
    total: pick('total'),
  };
}

/** Остаток непрочитанного одной беседы по 4 бакетам (`UNREAD_BUCKETS_LATERAL`, #456). */
export async function queryUnreadBucketsFor(
  client: RawSqlClient,
  conversationId: string,
  userId: string,
): Promise<UnreadBuckets> {
  const { unread } = await queryUnreadStateFor(client, conversationId, userId);
  return unread;
}

/** Остаток непрочитанного (4 бакета + счётчик упоминаний/реплаев) одной беседы (#456, #1845). */
export async function queryUnreadStateFor(
  client: RawSqlClient,
  conversationId: string,
  userId: string,
): Promise<{ unread: UnreadBuckets; unreadMentionsCount: number }> {
  const rows = await client.$queryRaw<
    Array<{
      unread_urgent: number;
      unread_important: number;
      unread_normal: number;
      unread_quiet: number;
      unread_mentions: number;
    }>
  >(Prisma.sql`
    SELECT ub.unread_urgent, ub.unread_important, ub.unread_normal, ub.unread_quiet,
           COALESCE(ub.unread_mentions, 0)::int AS unread_mentions
    FROM conversation_members cm
    JOIN conversations c ON c.id = cm.conversation_id
    ${UNREAD_BUCKETS_LATERAL(userId)}
    WHERE cm.user_id = ${userId}::uuid AND c.id = ${conversationId}::uuid
    LIMIT 1
  `);
  const r = rows[0];
  return r
    ? {
        unread: {
          urgent: r.unread_urgent,
          important: r.unread_important,
          normal: r.unread_normal,
          quiet: r.unread_quiet,
        },
        unreadMentionsCount: r.unread_mentions,
      }
    : { unread: { ...EMPTY_UNREAD_BUCKETS }, unreadMentionsCount: 0 };
}

/** Батчевый подсчёт 4-уровневых непрочитанных (`urgent/important/normal/quiet`) чатов задач (#2068). */
export async function queryTaskUnreadBuckets(
  client: RawSqlClient,
  taskIds: readonly string[],
  userId: string,
): Promise<Map<string, UnreadBuckets>> {
  const unique = [...new Set(taskIds)];
  if (unique.length === 0) return new Map();
  const rows = await client.$queryRaw<
    Array<{
      task_id: string;
      unread_urgent: number;
      unread_important: number;
      unread_normal: number;
      unread_quiet: number;
    }>
  >(Prisma.sql`
    SELECT c.task_id, ub.unread_urgent, ub.unread_important, ub.unread_normal, ub.unread_quiet
    FROM conversations c
    JOIN conversation_members cm
      ON cm.conversation_id = c.id
      AND cm.user_id = ${userId}::uuid
    ${UNREAD_BUCKETS_LATERAL(userId)}
    WHERE c.type = 'task'
      AND c.task_id = ANY(${unique}::uuid[])
  `);
  const map = new Map<string, UnreadBuckets>();
  for (const r of rows) {
    if (
      r.unread_urgent > 0 ||
      r.unread_important > 0 ||
      r.unread_normal > 0 ||
      r.unread_quiet > 0
    ) {
      map.set(r.task_id, {
        urgent: r.unread_urgent,
        important: r.unread_important,
        normal: r.unread_normal,
        quiet: r.unread_quiet,
      });
    }
  }
  return map;
}
