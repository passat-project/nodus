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

  /** Возвращает страницу тредов канала (`limit + 1` для определения `hasMore`). */
  async listThreads(opts: ListChannelThreadsOpts): Promise<ChannelThreadRow[]> {
    const { conversationId, userId, isMember, scope, cursorSeq, limit } = opts;
    if (scope === 'mine' && !isMember) return [];

    const joinParticipants =
      scope === 'mine'
        ? Prisma.sql`JOIN thread_participants tp ON tp.thread_root_id = root.id AND tp.user_id = ${userId}::uuid`
        : isMember
          ? Prisma.sql`LEFT JOIN thread_participants tp ON tp.thread_root_id = root.id AND tp.user_id = ${userId}::uuid`
          : Prisma.sql`LEFT JOIN (SELECT NULL::uuid AS user_id, 0::bigint AS last_read_seq WHERE false) tp ON true`;

    const cursorWhere =
      cursorSeq !== undefined ? Prisma.sql`AND lr.seq < ${cursorSeq}::bigint` : Prisma.empty;

    return this.prisma.$queryRaw<ChannelThreadRow[]>(Prisma.sql`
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
        stats.replies_count,
        CASE WHEN tp.user_id IS NOT NULL THEN stats.unread_count ELSE 0 END AS unread_count,
        (tp.user_id IS NOT NULL) AS watching,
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
      FROM messages root
      ${joinParticipants}
      JOIN LATERAL (
        SELECT r.id, r.seq, r.author_id, r.text, r.text_format, r.created_at
        FROM messages r
        WHERE r.conversation_id = ${conversationId}::uuid
          AND r.thread_root_id = root.id
          AND r.kind <> 'system'
          AND r.deleted_at IS NULL
          AND NOT r.obliterated
        ORDER BY r.seq DESC
        LIMIT 1
      ) lr ON true
      JOIN LATERAL (
        SELECT
          COUNT(*)::int AS replies_count,
          COUNT(*) FILTER (
            WHERE tp.user_id IS NOT NULL
              AND r.author_id <> ${userId}::uuid
              AND r.seq > tp.last_read_seq
          )::int AS unread_count
        FROM messages r
        WHERE r.conversation_id = ${conversationId}::uuid
          AND r.thread_root_id = root.id
          AND r.kind <> 'system'
          AND r.deleted_at IS NULL
          AND NOT r.obliterated
      ) stats ON true
      WHERE root.conversation_id = ${conversationId}::uuid
        AND root.thread_root_id IS NULL
        AND NOT root.obliterated
        AND root.kind <> 'system'
        ${cursorWhere}
      ORDER BY lr.seq DESC
      LIMIT ${limit + 1}
    `);
  }
}
