import { Injectable } from '@nestjs/common';
import { EMPTY_UNREAD_BUCKETS, type UnreadBuckets } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import {
  ACTIVITY_EXPR,
  EFFECTIVE_MUTED_SQL,
  LIST_SELECT,
  NOT_CLOSED_ENTITY_QUIET_SQL,
  UNREAD_BUCKETS_LATERAL,
  type ConversationListRow,
} from '../conversations/conversations-list.select.js';
import type { ProjectFeedCandidateRow } from './project-feed.repository.js';
import {
  noProjectPoolSql,
  queryNoProjectFeedCandidates,
} from './project-space-no-project-feed.query.js';
import type { ProjectLastPreviewRow } from './project-space.repository.js';

/** Агрегат виртуального пространства «Без проекта» для списка вкладки «Проекты» (#1510). */
export interface NoProjectAggregate {
  unread: UnreadBuckets;
  lastActivityAt: Date | null;
  hasOpenOrUnread: boolean;
  hasAny: boolean;
  hasLetters: boolean;
  lastPreview: ProjectLastPreviewRow | null;
}

/** Сводка непрочитанных вкладок «Задачи» и «Письма» и состояния пространства. */
export interface SpaceEntitySummaryRow {
  tasksUnread: UnreadBuckets;
  lettersUnread: UnreadBuckets;
  hasLetters: boolean;
  pinned: boolean;
  muted: boolean;
}

/** Параметры выборки списка задач или писем внутри пространства проекта. */
export interface ListSpaceEntitiesOpts {
  userId: string;
  /** UUID реального проекта либо `null` для виртуального пространства «Без проекта». */
  projectId: string | null;
  /** Проекты, в которых пользователь является участником (исключаются из «Без проекта»). */
  memberProjectIds: readonly string[];
  /** Скрытые секретные проекты (`null` = fail-closed, исключить проектные задачи из «Без проекта»). */
  hiddenTaskProjectIds?: readonly string[] | null;
  kind: 'task' | 'letter';
  searchIds?: readonly string[];
  includeClosed: boolean;
  unreadOnly: boolean;
  offset: number;
  limit: number;
}

/** SQL-условие ранга приоритета непрочитанных: 3=urgent, 2=important, 1=normal, 0=quiet/read. */
const PRIORITY_RANK_SQL = Prisma.sql`(
  CASE
    WHEN NOT cm.snoozed AND ub.unread_urgent > 0 THEN 3
    WHEN NOT cm.snoozed AND ub.unread_important > 0 THEN 2
    WHEN NOT cm.snoozed AND ub.unread_normal > 0 THEN 1
    ELSE 0
  END
)`;

/**
 * Репозиторий сущностных потоков пространства проекта (#1510):
 * - агрегат виртуальной строки «Без проекта» во вкладке «Проекты»;
 * - сводка бакетов непрочитанных для вкладок «Задачи» и «Письма»;
 * - приоритетный список задач/писем внутри проекта и внутри «Без проекта»;
 * - хронологическая «Лента» виртуального пространства «Без проекта».
 */
@Injectable()
export class ProjectSpaceEntitiesRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Агрегат и последнее превью виртуального пространства «Без проекта». */
  async noProjectAggregate(
    userId: string,
    memberProjectIds: readonly string[],
    hiddenTaskProjectIds: readonly string[] | null = [],
  ): Promise<NoProjectAggregate> {
    const pool = noProjectPoolSql(memberProjectIds, hiddenTaskProjectIds);
    const [aggRows, previewRows] = await Promise.all([
      this.prisma.$queryRaw<
        Array<{
          unread_urgent: number;
          unread_important: number;
          unread_normal: number;
          unread_quiet: number;
          last_activity_at: Date | null;
          has_open_or_unread: boolean;
          has_any: boolean;
          has_letters: boolean;
        }>
      >(Prisma.sql`
        SELECT
          COALESCE(SUM(ub.unread_urgent) FILTER (WHERE NOT cm.hidden AND NOT cm.snoozed), 0)::int AS unread_urgent,
          COALESCE(SUM(ub.unread_important) FILTER (WHERE NOT cm.hidden AND NOT cm.snoozed), 0)::int AS unread_important,
          COALESCE(SUM(ub.unread_normal) FILTER (WHERE NOT cm.hidden AND NOT cm.snoozed), 0)::int AS unread_normal,
          COALESCE(SUM(ub.unread_quiet) FILTER (WHERE NOT cm.hidden AND NOT cm.snoozed AND ${NOT_CLOSED_ENTITY_QUIET_SQL}), 0)::int AS unread_quiet,
          MAX(lm.created_at) FILTER (WHERE NOT cm.hidden) AS last_activity_at,
          COALESCE(BOOL_OR(
            NOT cm.hidden AND (
              c.entity_closed = false
              OR (NOT cm.snoozed AND (ub.unread_urgent + ub.unread_important + ub.unread_normal) > 0)
            )
          ), false) AS has_open_or_unread,
          COUNT(*) FILTER (WHERE NOT cm.hidden) > 0 AS has_any,
          COALESCE(BOOL_OR(NOT cm.hidden AND c.type = 'letter'), false) AS has_letters
        FROM conversation_members cm
        JOIN conversations c ON c.id = cm.conversation_id
        ${UNREAD_BUCKETS_LATERAL(userId)}
        LEFT JOIN LATERAL (
          SELECT m.created_at
          FROM messages m
          WHERE m.conversation_id = c.id
            AND m.kind IN ('text', 'poll')
            AND m.deleted_at IS NULL
            AND NOT m.obliterated
          ORDER BY m.seq DESC
          LIMIT 1
        ) lm ON true
        WHERE cm.user_id = ${userId}::uuid AND ${pool}
      `),
      this.prisma.$queryRaw<
        Array<{
          conversation_id: string;
          conversation_type: string;
          task_id: string | null;
          letter_id: string | null;
          node_id: string | null;
          author_id: string;
          text: string;
          kind: string;
          created_at: Date;
          has_attachments: boolean;
        }>
      >(Prisma.sql`
        SELECT
          c.id AS conversation_id,
          c.type AS conversation_type,
          c.task_id,
          c.letter_id,
          c.node_id,
          lm.author_id,
          lm.text,
          lm.kind,
          lm.created_at,
          EXISTS (SELECT 1 FROM message_attachments ma WHERE ma.message_id = lm.id) AS has_attachments
        FROM conversation_members cm
        JOIN conversations c ON c.id = cm.conversation_id
        JOIN LATERAL (
          SELECT m.id, m.author_id, m.text, m.kind, m.created_at
          FROM messages m
          WHERE m.conversation_id = c.id
            AND m.kind IN ('text', 'poll')
            AND m.deleted_at IS NULL
            AND NOT m.obliterated
          ORDER BY m.seq DESC
          LIMIT 1
        ) lm ON true
        WHERE cm.user_id = ${userId}::uuid AND NOT cm.hidden AND ${pool}
        ORDER BY lm.created_at DESC, lm.id DESC
        LIMIT 1
      `),
    ]);

    const r = aggRows[0];
    const p = previewRows[0];
    return {
      unread: r
        ? {
            urgent: r.unread_urgent,
            important: r.unread_important,
            normal: r.unread_normal,
            quiet: r.unread_quiet,
          }
        : { ...EMPTY_UNREAD_BUCKETS },
      lastActivityAt: r?.last_activity_at ?? null,
      hasOpenOrUnread: r?.has_open_or_unread ?? false,
      hasAny: r?.has_any ?? false,
      hasLetters: r?.has_letters ?? false,
      lastPreview: p
        ? {
            projectId: 'no-project',
            conversationId: p.conversation_id,
            conversationType: p.conversation_type,
            taskId: p.task_id,
            letterId: p.letter_id,
            nodeId: p.node_id,
            authorId: p.author_id,
            text: p.text,
            kind: p.kind,
            createdAt: p.created_at,
            hasAttachments: p.has_attachments,
          }
        : null,
    };
  }

  /** Сводка бакетов вкладок «Задачи» и «Письма» и состояния `pinned`/`muted` пространства. */
  async spaceSummary(
    userId: string,
    projectId: string | null,
    memberProjectIds: readonly string[],
    hiddenTaskProjectIds: readonly string[] | null = [],
  ): Promise<SpaceEntitySummaryRow> {
    const scopeWhere =
      projectId !== null
        ? Prisma.sql`c.project_id = ${projectId}::uuid`
        : noProjectPoolSql(memberProjectIds, hiddenTaskProjectIds);
    const rows = await this.prisma.$queryRaw<
      Array<{
        tasks_urgent: number;
        tasks_important: number;
        tasks_normal: number;
        tasks_quiet: number;
        letters_urgent: number;
        letters_important: number;
        letters_normal: number;
        letters_quiet: number;
        has_letters: boolean;
        pinned: boolean;
        muted: boolean;
      }>
    >(Prisma.sql`
      SELECT
        COALESCE(SUM(ub.unread_urgent) FILTER (WHERE c.type = 'task' AND NOT cm.hidden AND NOT cm.snoozed), 0)::int AS tasks_urgent,
        COALESCE(SUM(ub.unread_important) FILTER (WHERE c.type = 'task' AND NOT cm.hidden AND NOT cm.snoozed), 0)::int AS tasks_important,
        COALESCE(SUM(ub.unread_normal) FILTER (WHERE c.type = 'task' AND NOT cm.hidden AND NOT cm.snoozed), 0)::int AS tasks_normal,
        COALESCE(SUM(ub.unread_quiet) FILTER (WHERE c.type = 'task' AND NOT cm.hidden AND NOT cm.snoozed AND ${NOT_CLOSED_ENTITY_QUIET_SQL}), 0)::int AS tasks_quiet,
        COALESCE(SUM(ub.unread_urgent) FILTER (WHERE c.type = 'letter' AND NOT cm.hidden AND NOT cm.snoozed), 0)::int AS letters_urgent,
        COALESCE(SUM(ub.unread_important) FILTER (WHERE c.type = 'letter' AND NOT cm.hidden AND NOT cm.snoozed), 0)::int AS letters_important,
        COALESCE(SUM(ub.unread_normal) FILTER (WHERE c.type = 'letter' AND NOT cm.hidden AND NOT cm.snoozed), 0)::int AS letters_normal,
        COALESCE(SUM(ub.unread_quiet) FILTER (WHERE c.type = 'letter' AND NOT cm.hidden AND NOT cm.snoozed AND ${NOT_CLOSED_ENTITY_QUIET_SQL}), 0)::int AS letters_quiet,
        COALESCE(BOOL_OR(NOT cm.hidden AND c.type = 'letter'), false) AS has_letters,
        COALESCE(BOOL_OR(cm.pinned) FILTER (WHERE c.type IN ('project_chat', 'project_channel')), false) AS pinned,
        COALESCE(BOOL_AND(${EFFECTIVE_MUTED_SQL}) FILTER (WHERE c.type IN ('project_chat', 'project_channel')), false) AS muted
      FROM conversation_members cm
      JOIN conversations c ON c.id = cm.conversation_id
      ${UNREAD_BUCKETS_LATERAL(userId)}
      WHERE cm.user_id = ${userId}::uuid AND ${scopeWhere}
    `);
    const r = rows[0];
    return r
      ? {
          tasksUnread: {
            urgent: r.tasks_urgent,
            important: r.tasks_important,
            normal: r.tasks_normal,
            quiet: r.tasks_quiet,
          },
          lettersUnread: {
            urgent: r.letters_urgent,
            important: r.letters_important,
            normal: r.letters_normal,
            quiet: r.letters_quiet,
          },
          hasLetters: r.has_letters,
          pinned: r.pinned,
          muted: r.muted,
        }
      : {
          tasksUnread: { ...EMPTY_UNREAD_BUCKETS },
          lettersUnread: { ...EMPTY_UNREAD_BUCKETS },
          hasLetters: false,
          pinned: false,
          muted: false,
        };
  }

  /** Список задач или писем внутри проекта / «Без проекта» с приоритетной сортировкой. */
  async listEntityConversations(opts: ListSpaceEntitiesOpts): Promise<ConversationListRow[]> {
    const conditions: Prisma.Sql[] = [
      Prisma.sql`cm.user_id = ${opts.userId}::uuid`,
      Prisma.sql`cm.hidden = false`,
      Prisma.sql`c.type = ${opts.kind}`,
    ];
    if (opts.projectId !== null) {
      conditions.push(Prisma.sql`c.project_id = ${opts.projectId}::uuid`);
    } else {
      conditions.push(noProjectPoolSql(opts.memberProjectIds, opts.hiddenTaskProjectIds));
    }
    if (opts.searchIds !== undefined) {
      if (opts.searchIds.length === 0) return [];
      const col = opts.kind === 'task' ? Prisma.sql`c.task_id` : Prisma.sql`c.letter_id`;
      conditions.push(Prisma.sql`${col} = ANY(${[...opts.searchIds]}::uuid[])`);
    }
    if (!opts.includeClosed && opts.searchIds === undefined) {
      conditions.push(
        Prisma.sql`(c.entity_closed = false OR (NOT cm.snoozed AND (ub.unread_urgent + ub.unread_important + ub.unread_normal) > 0))`,
      );
    }
    if (opts.unreadOnly) {
      conditions.push(
        Prisma.sql`NOT cm.snoozed AND (ub.unread_urgent + ub.unread_important + ub.unread_normal + ub.unread_quiet) > 0`,
      );
    }
    const activity = ACTIVITY_EXPR(opts.userId);
    const where = Prisma.join(conditions, ' AND ');
    return this.prisma.$queryRaw<ConversationListRow[]>(Prisma.sql`
      ${LIST_SELECT(opts.userId)}
      WHERE ${where}
      ORDER BY cm.pinned DESC, ${PRIORITY_RANK_SQL} DESC, ${activity} DESC NULLS LAST, c.id DESC
      OFFSET ${opts.offset}
      LIMIT ${opts.limit + 1}
    `);
  }

  /** Хронологические кандидаты «Ленты» виртуального пространства «Без проекта» (`at DESC`). */
  listNoProjectFeedCandidates(params: {
    userId: string;
    memberProjectIds: readonly string[];
    hiddenTaskProjectIds?: readonly string[] | null;
    limit: number;
    cursor?: { at: string; id: string };
  }): Promise<Array<ProjectFeedCandidateRow & { projectId: string | null }>> {
    return queryNoProjectFeedCandidates(this.prisma, params);
  }
}
