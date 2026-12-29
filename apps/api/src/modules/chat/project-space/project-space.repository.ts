import { Injectable } from '@nestjs/common';
import { EMPTY_UNREAD_BUCKETS, type UnreadBuckets } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import {
  EFFECTIVE_MUTED_SQL,
  NOT_CLOSED_ENTITY_QUIET_SQL,
  UNREAD_BUCKETS_LATERAL,
} from '../conversations/conversations-list.select.js';

/** Агрегированное состояние одного проекта для строки списка вкладки «Проекты». */
export interface ProjectListAggregateRow {
  projectId: string;
  pinned: boolean;
  muted: boolean;
  hasLetters: boolean;
  unread: UnreadBuckets;
  lastActivityAt: Date | null;
}

/** Последнее живое сообщение проекта среди бесед, в которых состоит пользователь. */
export interface ProjectLastPreviewRow {
  projectId: string;
  conversationId: string;
  conversationType: string;
  taskId: string | null;
  letterId: string | null;
  nodeId: string | null;
  authorId: string;
  text: string;
  kind: string;
  createdAt: Date;
  hasAttachments: boolean;
}

/** Сводка живой беседы папки `project_node` для дерева вкладки «Папки». */
export interface ProjectNodeSummaryRow {
  nodeId: string;
  conversationId: string;
  following: boolean;
  unread: UnreadBuckets;
  lastActivityAt: Date | null;
  messageCount: number;
}

/**
 * LATERAL-выборка последнего видимого `text`/`poll` сообщения беседы проекта (#1955):
 * для канала проекта (`project_channel`) учитываются только корневые посты и живые ответы
 * в наблюдаемых пользователем тредах (`thread_participants`) — чужие треды не поднимают
 * проект вверх и не перебивают превью (единое правило с вкладкой «Чаты»).
 */
const PROJECT_VISIBLE_LAST_MESSAGE_LATERAL = (userId: string): Prisma.Sql => Prisma.sql`
  SELECT cand.id, cand.author_id, cand.text, cand.kind, cand.created_at
  FROM (
    (
      SELECT m.id, m.seq, m.author_id, m.text, m.kind, m.created_at
      FROM messages m
      WHERE m.conversation_id = c.id
        AND (c.type <> 'project_channel' OR m.thread_root_id IS NULL)
        AND m.kind IN ('text', 'poll')
        AND m.deleted_at IS NULL
        AND NOT m.obliterated
      ORDER BY m.seq DESC
      LIMIT 1
    )
    UNION ALL
    (
      SELECT tr.id, tr.seq, tr.author_id, tr.text, tr.kind, tr.created_at
      FROM thread_participants tp
      JOIN messages root ON root.id = tp.thread_root_id AND root.conversation_id = c.id
      JOIN LATERAL (
        SELECT r.id, r.seq, r.author_id, r.text, r.kind, r.created_at
        FROM messages r
        WHERE r.conversation_id = c.id
          AND r.thread_root_id = tp.thread_root_id
          AND r.kind IN ('text', 'poll')
          AND r.deleted_at IS NULL
          AND NOT r.obliterated
        ORDER BY r.seq DESC
        LIMIT 1
      ) tr ON true
      WHERE c.type = 'project_channel' AND tp.user_id = ${userId}::uuid
      ORDER BY tr.seq DESC
      LIMIT 1
    )
  ) cand
  ORDER BY cand.seq DESC
  LIMIT 1
`;

/**
 * Репозиторий пространства проекта в мессенджере (#456): агрегаты строки списка
 * вкладки «Проекты», сводка живых чатов папок (`nodes-summary`) и синхронное
 * закрепление/отключение звука проекта (`PATCH /chat/projects/:projectId`).
 */
@Injectable()
export class ProjectSpaceRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Агрегаты непрочитанных, `pinned`/`muted` и времени активности для набора проектов. */
  async projectListAggregates(
    userId: string,
    projectIds: readonly string[],
  ): Promise<Map<string, ProjectListAggregateRow>> {
    if (projectIds.length === 0) return new Map();
    const rows = await this.prisma.$queryRaw<
      Array<{
        project_id: string;
        pinned: boolean;
        muted: boolean;
        has_letters: boolean;
        unread_urgent: number;
        unread_important: number;
        unread_normal: number;
        unread_quiet: number;
        last_activity_at: Date | null;
      }>
    >(Prisma.sql`
      SELECT
        c.project_id,
        COALESCE(BOOL_OR(cm.pinned) FILTER (WHERE c.type IN ('project_chat', 'project_channel')), false) AS pinned,
        COALESCE(BOOL_AND(${EFFECTIVE_MUTED_SQL}) FILTER (WHERE c.type IN ('project_chat', 'project_channel')), false) AS muted,
        COALESCE(BOOL_OR(NOT cm.hidden AND c.type = 'letter'), false) AS has_letters,
        COALESCE(SUM(ub.unread_urgent) FILTER (WHERE NOT cm.hidden AND NOT cm.snoozed), 0)::int AS unread_urgent,
        COALESCE(SUM(ub.unread_important) FILTER (WHERE NOT cm.hidden AND NOT cm.snoozed), 0)::int AS unread_important,
        COALESCE(SUM(ub.unread_normal) FILTER (WHERE NOT cm.hidden AND NOT cm.snoozed), 0)::int AS unread_normal,
        COALESCE(SUM(ub.unread_quiet) FILTER (WHERE NOT cm.hidden AND NOT cm.snoozed AND ${NOT_CLOSED_ENTITY_QUIET_SQL}), 0)::int AS unread_quiet,
        MAX(lm.created_at) FILTER (WHERE NOT cm.hidden) AS last_activity_at
      FROM conversation_members cm
      JOIN conversations c ON c.id = cm.conversation_id
      ${UNREAD_BUCKETS_LATERAL(userId)}
      LEFT JOIN LATERAL (
        ${PROJECT_VISIBLE_LAST_MESSAGE_LATERAL(userId)}
      ) lm ON true
      WHERE cm.user_id = ${userId}::uuid
        AND c.project_id = ANY(${[...projectIds]}::uuid[])
      GROUP BY c.project_id
    `);
    const result = new Map<string, ProjectListAggregateRow>();
    for (const r of rows) {
      result.set(r.project_id, {
        projectId: r.project_id,
        pinned: r.pinned,
        muted: r.muted,
        hasLetters: r.has_letters,
        unread: {
          urgent: r.unread_urgent,
          important: r.unread_important,
          normal: r.unread_normal,
          quiet: r.unread_quiet,
        },
        lastActivityAt: r.last_activity_at,
      });
    }
    return result;
  }

  /** Последнее живое `text`/`poll` сообщение в каждом проекте (из бесед участия пользователя
   *  с учётом правила наблюдаемых тредов в канале проекта, #1955). */
  async projectLastPreviews(
    userId: string,
    projectIds: readonly string[],
  ): Promise<Map<string, ProjectLastPreviewRow>> {
    if (projectIds.length === 0) return new Map();
    const rows = await this.prisma.$queryRaw<
      Array<{
        project_id: string;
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
      SELECT DISTINCT ON (c.project_id)
        c.project_id,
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
        ${PROJECT_VISIBLE_LAST_MESSAGE_LATERAL(userId)}
      ) lm ON true
      WHERE cm.user_id = ${userId}::uuid
        AND NOT cm.hidden
        AND c.project_id = ANY(${[...projectIds]}::uuid[])
      ORDER BY c.project_id, lm.created_at DESC, lm.id DESC
    `);
    const map = new Map<string, ProjectLastPreviewRow>();
    for (const r of rows) {
      map.set(r.project_id, {
        projectId: r.project_id,
        conversationId: r.conversation_id,
        conversationType: r.conversation_type,
        taskId: r.task_id,
        letterId: r.letter_id,
        nodeId: r.node_id,
        authorId: r.author_id,
        text: r.text,
        kind: r.kind,
        createdAt: r.created_at,
        hasAttachments: r.has_attachments,
      });
    }
    return map;
  }

  /** Сводка всех живых чатов папок `project_node` проекта с бакетами непрочитанных пользователя. */
  async nodesSummary(projectId: string, userId: string): Promise<ProjectNodeSummaryRow[]> {
    const rows = await this.prisma.$queryRaw<
      Array<{
        node_id: string;
        conversation_id: string;
        following: boolean;
        has_member: boolean;
        unread_urgent: number;
        unread_important: number;
        unread_normal: number;
        unread_quiet: number;
        last_activity_at: Date | null;
        message_count: number;
      }>
    >(Prisma.sql`
      SELECT
        c.node_id,
        c.id AS conversation_id,
        COALESCE(cm.following, false) AS following,
        (cm.user_id IS NOT NULL) AS has_member,
        COALESCE(ub.unread_urgent, 0)::int AS unread_urgent,
        COALESCE(ub.unread_important, 0)::int AS unread_important,
        COALESCE(ub.unread_normal, 0)::int AS unread_normal,
        COALESCE(ub.unread_quiet, 0)::int AS unread_quiet,
        st.last_activity_at,
        st.message_count::int AS message_count
      FROM conversations c
      JOIN LATERAL (
        SELECT COUNT(*)::int AS message_count, MAX(m.created_at) AS last_activity_at
        FROM messages m
        WHERE m.conversation_id = c.id
          AND m.deleted_at IS NULL
          AND NOT m.obliterated
      ) st ON st.message_count > 0
      LEFT JOIN conversation_members cm
        ON cm.conversation_id = c.id AND cm.user_id = ${userId}::uuid
      ${UNREAD_BUCKETS_LATERAL(userId)}
      WHERE c.type = 'project_node'
        AND c.project_id = ${projectId}::uuid
        AND c.node_id IS NOT NULL
      ORDER BY st.last_activity_at DESC NULLS LAST, c.id DESC
    `);
    return rows.map((r) => ({
      nodeId: r.node_id,
      conversationId: r.conversation_id,
      following: r.following,
      unread: r.has_member
        ? {
            urgent: r.unread_urgent,
            important: r.unread_important,
            normal: r.unread_normal,
            quiet: r.unread_quiet,
          }
        : { ...EMPTY_UNREAD_BUCKETS },
      lastActivityAt: r.last_activity_at,
      messageCount: r.message_count,
    }));
  }

  /** Обновляет `pinned` (на Канал + Общий чат) и `muted` (на ВСЕ беседы проекта, #1510) в одной tx. */
  async setProjectPinMute(
    tx: TransactionClient,
    projectId: string,
    userId: string,
    patch: { pinned?: boolean; muted?: boolean },
  ): Promise<{ pinned: boolean; muted: boolean }> {
    if (patch.pinned !== undefined) {
      await tx.$executeRaw(Prisma.sql`
        UPDATE conversation_members cm
        SET pinned = ${patch.pinned}, updated_at = now()
        FROM conversations c
        WHERE cm.conversation_id = c.id
          AND cm.user_id = ${userId}::uuid
          AND c.project_id = ${projectId}::uuid
          AND c.type IN ('project_chat', 'project_channel')
      `);
    }
    if (patch.muted !== undefined) {
      await tx.$executeRaw(Prisma.sql`
        UPDATE conversation_members cm
        SET muted = ${patch.muted}, muted_until = NULL, mute_mode = 'all', updated_at = now()
        FROM conversations c
        WHERE cm.conversation_id = c.id
          AND cm.user_id = ${userId}::uuid
          AND c.project_id = ${projectId}::uuid
      `);
    }
    const rows = await tx.$queryRaw<Array<{ pinned: boolean; muted: boolean }>>(Prisma.sql`
      SELECT
        COALESCE(BOOL_OR(cm.pinned), false) AS pinned,
        COALESCE(BOOL_AND(${EFFECTIVE_MUTED_SQL}), false) AS muted
      FROM conversation_members cm
      JOIN conversations c ON c.id = cm.conversation_id
      WHERE cm.user_id = ${userId}::uuid
        AND c.project_id = ${projectId}::uuid
        AND c.type IN ('project_chat', 'project_channel')
    `);
    return rows[0] ?? { pinned: false, muted: false };
  }
}
