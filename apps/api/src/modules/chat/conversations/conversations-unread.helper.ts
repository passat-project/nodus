import { EMPTY_UNREAD_BUCKETS, type ChatUnreadSummary, type UnreadBuckets } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { UNREAD_BUCKETS_LATERAL } from './conversations-list.select.js';

/** Минимальный клиент Prisma для сырых SELECT-запросов непрочитанных. */
type RawSqlClient = Pick<TransactionClient, '$queryRaw'>;

/**
 * SQL-запросы 4-бакетных непрочитанных (`urgent/important/normal/quiet`) по
 * вкладкам мессенджера и по одной беседе (вынесено из `ConversationsRepository`, I5).
 */
export async function queryUnreadSummaryForUser(
  prisma: RawSqlClient,
  userId: string,
): Promise<ChatUnreadSummary> {
  type SummarySqlRow = Record<
    `${'chats' | 'projects' | 'tasks' | 'letters' | 'total'}_${'urgent' | 'important' | 'normal' | 'quiet'}`,
    number
  >;
  const chatsFilter = Prisma.sql`(c.type IN ('direct', 'group') OR (c.type = 'project_channel' AND c.project_id IS NULL))`;
  const rows = await prisma.$queryRaw<SummarySqlRow[]>(Prisma.sql`
    SELECT
      COALESCE(SUM(ub.unread_urgent) FILTER (WHERE ${chatsFilter}), 0)::int AS chats_urgent,
      COALESCE(SUM(ub.unread_important) FILTER (WHERE ${chatsFilter}), 0)::int AS chats_important,
      COALESCE(SUM(ub.unread_normal) FILTER (WHERE ${chatsFilter}), 0)::int AS chats_normal,
      COALESCE(SUM(ub.unread_quiet) FILTER (WHERE ${chatsFilter}), 0)::int AS chats_quiet,
      COALESCE(SUM(ub.unread_urgent) FILTER (WHERE c.project_id IS NOT NULL), 0)::int AS projects_urgent,
      COALESCE(SUM(ub.unread_important) FILTER (WHERE c.project_id IS NOT NULL), 0)::int AS projects_important,
      COALESCE(SUM(ub.unread_normal) FILTER (WHERE c.project_id IS NOT NULL), 0)::int AS projects_normal,
      COALESCE(SUM(ub.unread_quiet) FILTER (WHERE c.project_id IS NOT NULL), 0)::int AS projects_quiet,
      COALESCE(SUM(ub.unread_urgent) FILTER (WHERE c.type = 'task'), 0)::int AS tasks_urgent,
      COALESCE(SUM(ub.unread_important) FILTER (WHERE c.type = 'task'), 0)::int AS tasks_important,
      COALESCE(SUM(ub.unread_normal) FILTER (WHERE c.type = 'task'), 0)::int AS tasks_normal,
      COALESCE(SUM(ub.unread_quiet) FILTER (WHERE c.type = 'task'), 0)::int AS tasks_quiet,
      COALESCE(SUM(ub.unread_urgent) FILTER (WHERE c.type = 'letter'), 0)::int AS letters_urgent,
      COALESCE(SUM(ub.unread_important) FILTER (WHERE c.type = 'letter'), 0)::int AS letters_important,
      COALESCE(SUM(ub.unread_normal) FILTER (WHERE c.type = 'letter'), 0)::int AS letters_normal,
      COALESCE(SUM(ub.unread_quiet) FILTER (WHERE c.type = 'letter'), 0)::int AS letters_quiet,
      COALESCE(SUM(ub.unread_urgent), 0)::int AS total_urgent,
      COALESCE(SUM(ub.unread_important), 0)::int AS total_important,
      COALESCE(SUM(ub.unread_normal), 0)::int AS total_normal,
      COALESCE(SUM(ub.unread_quiet), 0)::int AS total_quiet
    FROM conversation_members cm
    JOIN conversations c ON c.id = cm.conversation_id
    ${UNREAD_BUCKETS_LATERAL(userId)}
    WHERE cm.user_id = ${userId}::uuid
      AND cm.hidden = false
      AND cm.snoozed = false
  `);
  const r = rows[0];
  if (!r) {
    return {
      chats: { ...EMPTY_UNREAD_BUCKETS },
      projects: { ...EMPTY_UNREAD_BUCKETS },
      tasks: { ...EMPTY_UNREAD_BUCKETS },
      letters: { ...EMPTY_UNREAD_BUCKETS },
      total: { ...EMPTY_UNREAD_BUCKETS },
    };
  }
  const pick = (p: 'chats' | 'projects' | 'tasks' | 'letters' | 'total'): UnreadBuckets => ({
    urgent: r[`${p}_urgent`],
    important: r[`${p}_important`],
    normal: r[`${p}_normal`],
    quiet: r[`${p}_quiet`],
  });
  return {
    chats: pick('chats'),
    projects: pick('projects'),
    tasks: pick('tasks'),
    letters: pick('letters'),
    total: pick('total'),
  };
}

/** Остаток непрочитанного одной беседы по 4 бакетам (`UNREAD_BUCKETS_LATERAL`, #456). */
export async function queryUnreadBucketsFor(
  client: RawSqlClient,
  conversationId: string,
  userId: string,
): Promise<UnreadBuckets> {
  const rows = await client.$queryRaw<
    Array<{
      unread_urgent: number;
      unread_important: number;
      unread_normal: number;
      unread_quiet: number;
    }>
  >(Prisma.sql`
    SELECT ub.unread_urgent, ub.unread_important, ub.unread_normal, ub.unread_quiet
    FROM conversation_members cm
    JOIN conversations c ON c.id = cm.conversation_id
    ${UNREAD_BUCKETS_LATERAL(userId)}
    WHERE cm.user_id = ${userId}::uuid AND c.id = ${conversationId}::uuid
    LIMIT 1
  `);
  const r = rows[0];
  return r
    ? {
        urgent: r.unread_urgent,
        important: r.unread_important,
        normal: r.unread_normal,
        quiet: r.unread_quiet,
      }
    : { ...EMPTY_UNREAD_BUCKETS };
}
