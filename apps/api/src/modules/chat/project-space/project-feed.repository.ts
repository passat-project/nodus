import { Injectable } from '@nestjs/common';
import type { ProjectFeedCardKind, UnreadBuckets } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import { loadProjectFeedPreviewsAndAuthors } from './project-feed-previews.helper.js';

/** Сырая строка-кандидат карточки «Ленты» проекта из SQL. */
export interface ProjectFeedCandidateRow {
  id: string;
  kind: ProjectFeedCardKind;
  conversationId: string;
  rootMessageId: string | null;
  rootSeq: number | null;
  taskId: string | null;
  letterId: string | null;
  nodeId: string | null;
  entityClosed: boolean;
  at: Date;
  totalRepliesCount: number;
  isMember: boolean;
  following: boolean;
  unread: UnreadBuckets;
}

/** Сырое превью-сообщение для карточки «Ленты» проекта. */
export interface FeedPreviewSqlRow {
  cardId: string;
  id: string;
  seq: number;
  authorId: string;
  text: string;
  kind: string;
  urgent: boolean;
  createdAt: Date;
  attachmentKind: 'image' | 'video' | 'voice' | 'file' | 'sticker' | null;
  hasAttachments: boolean;
}

/** Параметры выборки страницы «Ленты» проекта. */
export interface ListProjectFeedParams {
  projectId: string;
  userId: string;
  visibleTaskIds: readonly string[];
  visibleLetterIds: readonly string[];
  confidentialTaskIds: readonly string[];
  confidentialLetterIds: readonly string[];
  limit: number;
  cursor?: { at: string; id: string };
}

/** Предикат «важное сообщение (`high`)» для расчёта 4 бакетов внутри «Ленты» (#1677):
 *  только `@упоминания` / `@all` и прямые ответы (`reply`) на сообщения пользователя. */
const feedImportantSql = (userId: string): Prisma.Sql => Prisma.sql`(
  (um.mentioned_user_ids IS NOT NULL AND (
    um.mentioned_user_ids @> to_jsonb(${userId}::text)
    OR um.mentioned_user_ids @> to_jsonb('all'::text)
  ))
  OR (um.reply_to_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM messages rm WHERE rm.id = um.reply_to_id AND rm.author_id = ${userId}::uuid
  ))
)`;

/**
 * SQL-репозиторий общей «Ленты» проекта (#456): собирает страницу кандидатов
 * (`channel_post`, `project_chat`, `project_node`, видимые `task`/`letter` с ≥ 1
 * живым `text`/`poll`) keyset-курсором `(at, id)` и догружает превью (≤ 2 сообщений)
 * и до 3 уникальных последних авторов батчами без N+1.
 */
@Injectable()
export class ProjectFeedRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Страница кандидатов в порядке `at DESC, id DESC` (hasMore = `limit + 1`). */
  async listCandidates(params: ListProjectFeedParams): Promise<ProjectFeedCandidateRow[]> {
    const { projectId, userId, limit, cursor } = params;
    const visTasks = [...params.visibleTaskIds];
    const visLetters = [...params.visibleLetterIds];
    const confTasks = [...params.confidentialTaskIds];
    const confLetters = [...params.confidentialLetterIds];
    const imp = feedImportantSql(userId);
    const cursorWhere = cursor
      ? Prisma.sql`WHERE (at, id) < (${cursor.at}::timestamptz, ${cursor.id}::uuid)`
      : Prisma.empty;

    const rows = await this.prisma.$queryRaw<
      Array<{
        id: string;
        kind: ProjectFeedCardKind;
        conversation_id: string;
        root_message_id: string | null;
        root_seq: bigint | null;
        task_id: string | null;
        letter_id: string | null;
        node_id: string | null;
        entity_closed: boolean;
        at: Date;
        total_replies_count: number;
        is_member: boolean;
        following: boolean;
        unread_urgent: number;
        unread_important: number;
        unread_normal: number;
        unread_quiet: number;
      }>
    >(Prisma.sql`
      WITH candidates AS (
        SELECT
          m.id AS id,
          'channel_post'::text AS kind,
          c.id AS conversation_id,
          m.id AS root_message_id,
          m.seq AS root_seq,
          NULL::uuid AS task_id,
          NULL::uuid AS letter_id,
          NULL::uuid AS node_id,
          c.entity_closed,
          COALESCE(ts.last_reply_at, m.created_at) AS at,
          ts.reply_count::int AS total_replies_count,
          (cm.user_id IS NOT NULL) AS is_member,
          COALESCE(cm.following, false) AS following,
          COALESCE(ub.unread_urgent, 0)::int AS unread_urgent,
          COALESCE(ub.unread_important, 0)::int AS unread_important,
          COALESCE(ub.unread_normal, 0)::int AS unread_normal,
          COALESCE(ub.unread_quiet, 0)::int AS unread_quiet
        FROM conversations c
        JOIN messages m ON m.conversation_id = c.id
          AND m.thread_root_id IS NULL
          AND m.kind IN ('text', 'poll')
          AND m.deleted_at IS NULL
          AND NOT m.obliterated
        LEFT JOIN conversation_members cm
          ON cm.conversation_id = c.id AND cm.user_id = ${userId}::uuid
        LEFT JOIN LATERAL (
          SELECT COUNT(*)::int AS reply_count, MAX(r.created_at) AS last_reply_at
          FROM messages r
          WHERE r.conversation_id = c.id
            AND r.thread_root_id = m.id
            AND r.deleted_at IS NULL
            AND NOT r.obliterated
        ) ts ON true
        LEFT JOIN LATERAL (
          SELECT
            CASE WHEN cm.user_id IS NULL OR cm.snoozed THEN 0
                 ELSE COUNT(*) FILTER (WHERE um.urgent = true AND NOT (um.id = m.id AND um.seq <= cm.last_feed_read_seq))::int END AS unread_urgent,
            CASE WHEN cm.user_id IS NULL OR cm.snoozed THEN 0
                 ELSE COUNT(*) FILTER (WHERE NOT um.urgent AND NOT (um.id = m.id AND um.seq <= cm.last_feed_read_seq) AND NOT cm.muted AND ${imp})::int END AS unread_important,
            CASE WHEN cm.user_id IS NULL OR cm.snoozed THEN 0
                 ELSE COUNT(*) FILTER (WHERE NOT cm.muted AND cm.following = true
                   AND ((um.id = m.id AND um.seq <= cm.last_feed_read_seq)
                        OR (NOT (um.id = m.id AND um.seq <= cm.last_feed_read_seq) AND NOT um.urgent AND um.kind IN ('text', 'poll') AND NOT ${imp})))::int END AS unread_normal,
            CASE WHEN cm.user_id IS NULL OR cm.snoozed THEN 0
                 ELSE COUNT(*) FILTER (WHERE cm.following = true
                   AND (((um.id = m.id AND um.seq <= cm.last_feed_read_seq) AND cm.muted = true)
                        OR (NOT (um.id = m.id AND um.seq <= cm.last_feed_read_seq) AND NOT um.urgent
                            AND (cm.muted = true OR um.kind NOT IN ('text', 'poll'))
                            AND NOT (NOT cm.muted AND ${imp}))))::int END AS unread_quiet
          FROM messages um
          WHERE cm.user_id IS NOT NULL
            AND um.conversation_id = c.id
            AND (um.id = m.id OR um.thread_root_id = m.id)
            AND um.author_id <> ${userId}::uuid
            AND um.kind <> 'system'
            AND um.deleted_at IS NULL
            AND NOT um.obliterated
            AND (
              (um.id = m.id
               AND (um.seq > cm.last_feed_read_seq
                    OR (um.edit_notified_at IS NOT NULL
                        AND (cm.last_feed_read_at IS NULL OR um.edit_notified_at > cm.last_feed_read_at))))
              OR (um.id <> m.id
                  AND EXISTS (
                    SELECT 1 FROM thread_participants tp
                    WHERE tp.thread_root_id = m.id
                      AND tp.user_id = ${userId}::uuid
                      AND um.seq > tp.last_read_seq))
            )
        ) ub ON true
        WHERE c.type = 'project_channel'
          AND c.project_id = ${projectId}::uuid

        UNION ALL

        SELECT
          c.id AS id,
          c.type::text AS kind,
          c.id AS conversation_id,
          NULL::uuid AS root_message_id,
          NULL::bigint AS root_seq,
          c.task_id,
          c.letter_id,
          c.node_id,
          c.entity_closed,
          st.last_at AS at,
          st.msg_count::int AS total_replies_count,
          (cm.user_id IS NOT NULL) AS is_member,
          COALESCE(cm.following, false) AS following,
          COALESCE(ub.unread_urgent, 0)::int AS unread_urgent,
          COALESCE(ub.unread_important, 0)::int AS unread_important,
          COALESCE(ub.unread_normal, 0)::int AS unread_normal,
          COALESCE(ub.unread_quiet, 0)::int AS unread_quiet
        FROM conversations c
        LEFT JOIN conversation_members cm
          ON cm.conversation_id = c.id AND cm.user_id = ${userId}::uuid
        JOIN LATERAL (
          SELECT COUNT(*)::int AS msg_count, MAX(m.created_at) AS last_at
          FROM messages m
          WHERE m.conversation_id = c.id
            AND m.kind IN ('text', 'poll')
            AND m.deleted_at IS NULL
            AND NOT m.obliterated
        ) st ON st.msg_count > 0
        LEFT JOIN LATERAL (
          SELECT
            CASE WHEN cm.user_id IS NULL OR cm.snoozed THEN 0
                 ELSE COUNT(*) FILTER (WHERE um.urgent = true AND NOT (um.seq <= cm.last_read_seq))::int END AS unread_urgent,
            CASE WHEN cm.user_id IS NULL OR cm.snoozed THEN 0
                 ELSE COUNT(*) FILTER (WHERE NOT um.urgent AND NOT (um.seq <= cm.last_read_seq) AND NOT cm.muted AND ${imp})::int END AS unread_important,
            CASE WHEN cm.user_id IS NULL OR cm.snoozed THEN 0
                 ELSE COUNT(*) FILTER (WHERE NOT cm.muted AND cm.following = true
                   AND ((um.seq <= cm.last_read_seq)
                        OR (NOT (um.seq <= cm.last_read_seq) AND NOT um.urgent AND um.kind IN ('text', 'poll') AND NOT ${imp})))::int END AS unread_normal,
            CASE WHEN cm.user_id IS NULL OR cm.snoozed THEN 0
                 ELSE COUNT(*) FILTER (WHERE cm.following = true
                   AND (((um.seq <= cm.last_read_seq) AND cm.muted = true)
                        OR (NOT (um.seq <= cm.last_read_seq) AND NOT um.urgent
                            AND (cm.muted = true OR um.kind NOT IN ('text', 'poll'))
                            AND NOT (NOT cm.muted AND ${imp}))))::int END AS unread_quiet
          FROM messages um
          WHERE cm.user_id IS NOT NULL
            AND um.conversation_id = c.id
            AND um.author_id <> ${userId}::uuid
            AND um.kind <> 'system'
            AND um.deleted_at IS NULL
            AND NOT um.obliterated
            AND (um.seq > cm.last_read_seq
                 OR (um.edit_notified_at IS NOT NULL
                     AND (cm.last_read_at IS NULL OR um.edit_notified_at > cm.last_read_at)))
        ) ub ON true
        WHERE c.project_id = ${projectId}::uuid
          AND (
            c.type = 'project_chat'
            OR (c.type = 'project_node' AND c.node_id IS NOT NULL)
            OR (
              c.type = 'task'
              AND c.task_id = ANY(${visTasks}::uuid[])
              AND (cm.user_id IS NOT NULL OR NOT (c.task_id = ANY(${confTasks}::uuid[])))
            )
            OR (
              c.type = 'letter'
              AND c.letter_id = ANY(${visLetters}::uuid[])
              AND (cm.user_id IS NOT NULL OR NOT (c.letter_id = ANY(${confLetters}::uuid[])))
            )
          )
      )
      SELECT * FROM candidates
      ${cursorWhere}
      ORDER BY at DESC, id DESC
      LIMIT ${limit + 1}
    `);

    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      conversationId: r.conversation_id,
      rootMessageId: r.root_message_id,
      rootSeq: r.root_seq === null ? null : Number(r.root_seq),
      taskId: r.task_id,
      letterId: r.letter_id,
      nodeId: r.node_id,
      entityClosed: r.entity_closed,
      at: r.at,
      totalRepliesCount: r.total_replies_count,
      isMember: r.is_member,
      following: r.following,
      unread: {
        urgent: r.unread_urgent,
        important: r.unread_important,
        normal: r.unread_normal,
        quiet: r.unread_quiet,
      },
    }));
  }

  /**
   * Загружает превью-сообщения (≤ 2 в порядке `ASC`) и до 3 уникальных последних
   * авторов для страницы карточек батчами без N+1.
   */
  loadPreviewsAndAuthors(candidates: readonly ProjectFeedCandidateRow[]): Promise<{
    previewsByCard: Map<string, FeedPreviewSqlRow[]>;
    authorsByCard: Map<string, string[]>;
  }> {
    return loadProjectFeedPreviewsAndAuthors(this.prisma, candidates);
  }
}
