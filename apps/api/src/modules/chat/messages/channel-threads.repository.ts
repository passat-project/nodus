import { Injectable } from '@nestjs/common';
import type { ChannelThreadsScope } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';

/** Сырая строка списка обсуждений канала из SQL-выборки (#1955). */
export interface ChannelThreadRow {
  thread_root_id: string;
  root_seq: bigint;
  root_author_id: string;
  root_text: string;
  root_text_format: string | null;
  root_deleted_at: Date | null;
  root_attachment_kind: string | null;
  root_created_at: Date;
  replies_count: number;
  unread_count: number;
  watching: boolean;
  last_reply_id: string;
  last_reply_seq: bigint;
  last_reply_author_id: string;
  last_reply_text: string;
  last_reply_text_format: string | null;
  last_reply_attachment_kind: string | null;
  last_reply_created_at: Date;
}

/** Параметры выборки страницы обсуждений канала (`GET /chat/conversations/:id/threads`). */
export interface ListChannelThreadsOpts {
  conversationId: string;
  userId: string;
  /** Если `false` (режим `readOnly` без членства), наблюдение и непрочитанные всегда пусты. */
  isMember: boolean;
  scope: ChannelThreadsScope;
  /** Keyset-курсор: вернуть треды строго старше `last_reply_seq < cursorSeq` (уникален в беседе). */
  cursorSeq?: bigint;
  limit: number;
}

/**
 * Репозиторий панели «Обсуждения» канала (#1955): выборка тредов с ≥ 1 живым
 * несистемным ответом, отсортированных по последнему ответу (`last_reply_seq DESC`).
 * В режиме `mine` возвращает только треды из `thread_participants` пользователя;
 * в режиме `all` — все активные обсуждения канала.
 */
@Injectable()
export class ChannelThreadsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Возвращает страницу тредов канала (`limit + 1` для определения `hasMore`).
   *  Агрегирует живые ответы через CTE по partial-индексу `(conversation_id, thread_root_id, seq DESC)`,
   *  затем добирает корень, последний ответ и первые вложения строго для отобранной страницы (`≤ limit + 1`). */
  async listThreads(opts: ListChannelThreadsOpts): Promise<ChannelThreadRow[]> {
    const { conversationId, userId, isMember, scope, cursorSeq, limit } = opts;
    if (scope === 'mine' && !isMember) return [];

    const joinParticipants =
      scope === 'mine'
        ? Prisma.sql`JOIN thread_participants tp ON tp.thread_root_id = r.thread_root_id AND tp.user_id = ${userId}::uuid`
        : isMember
          ? Prisma.sql`LEFT JOIN thread_participants tp ON tp.thread_root_id = r.thread_root_id AND tp.user_id = ${userId}::uuid`
          : Prisma.sql`LEFT JOIN (SELECT NULL::uuid AS user_id, 0::bigint AS last_read_seq WHERE false) tp ON true`;

    const cursorHaving =
      cursorSeq !== undefined ? Prisma.sql`HAVING MAX(r.seq) < ${cursorSeq}::bigint` : Prisma.empty;

    return this.prisma.$queryRaw<ChannelThreadRow[]>(Prisma.sql`
      WITH active_threads AS (
        SELECT
          r.thread_root_id,
          MAX(r.seq) AS last_reply_seq,
          COUNT(*)::int AS replies_count,
          CASE
            WHEN tp.user_id IS NOT NULL THEN COUNT(*) FILTER (
              WHERE r.author_id <> ${userId}::uuid AND r.seq > tp.last_read_seq
            )::int
            ELSE 0
          END AS unread_count,
          (tp.user_id IS NOT NULL) AS watching
        FROM messages r
        ${joinParticipants}
        JOIN messages root_check
          ON root_check.id = r.thread_root_id
          AND root_check.conversation_id = ${conversationId}::uuid
          AND root_check.thread_root_id IS NULL
          AND NOT root_check.obliterated
          AND root_check.kind <> 'system'
        WHERE r.conversation_id = ${conversationId}::uuid
          AND r.thread_root_id IS NOT NULL
          AND r.kind <> 'system'
          AND r.deleted_at IS NULL
          AND NOT r.obliterated
        GROUP BY r.thread_root_id, tp.user_id, tp.last_read_seq
        ${cursorHaving}
        ORDER BY MAX(r.seq) DESC
        LIMIT ${limit + 1}
      )
      SELECT
        root.id AS thread_root_id,
        root.seq AS root_seq,
        root.author_id AS root_author_id,
        CASE WHEN root.deleted_at IS NULL THEN root.text ELSE '' END AS root_text,
        CASE WHEN root.deleted_at IS NULL THEN root.text_format ELSE 'plain' END AS root_text_format,
        root.deleted_at AS root_deleted_at,
        CASE
          WHEN root.deleted_at IS NULL THEN (
            SELECT ma.kind FROM message_attachments ma
            WHERE ma.message_id = root.id
            ORDER BY ma.sort_order ASC, ma.id ASC
            LIMIT 1
          )
          ELSE NULL
        END AS root_attachment_kind,
        root.created_at AS root_created_at,
        at.replies_count,
        at.unread_count,
        at.watching,
        lr.id AS last_reply_id,
        lr.seq AS last_reply_seq,
        lr.author_id AS last_reply_author_id,
        lr.text AS last_reply_text,
        lr.text_format AS last_reply_text_format,
        (
          SELECT ma.kind FROM message_attachments ma
          WHERE ma.message_id = lr.id
          ORDER BY ma.sort_order ASC, ma.id ASC
          LIMIT 1
        ) AS last_reply_attachment_kind,
        lr.created_at AS last_reply_created_at
      FROM active_threads at
      JOIN messages root ON root.id = at.thread_root_id
      JOIN messages lr
        ON lr.conversation_id = ${conversationId}::uuid
        AND lr.seq = at.last_reply_seq
      ORDER BY at.last_reply_seq DESC
    `);
  }
}
