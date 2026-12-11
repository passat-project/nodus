import { Injectable } from '@nestjs/common';
import type { ConversationType, EntityMentionKind, EntityMentionSource } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';

/** Сырая строка выборки обратных ссылок (до гидрации имён через порты). */
export interface BacklinkQueryRow {
  id: string;
  messageId: string;
  conversationId: string;
  threadRootId: string | null;
  authorId: string;
  source: EntityMentionSource;
  createdAt: Date;
  createdAtIso: string;
  messageText: string;
  conversationType: ConversationType;
  conversationTitle: string | null;
  conversationProjectId: string | null;
  conversationTaskId: string | null;
  conversationLetterId: string | null;
  conversationNodeId: string | null;
}

/** Keyset-курсор списка обратных ссылок по `(created_at DESC, message_id DESC)`. */
export interface BacklinkCursor {
  createdAt: string;
  messageId: string;
}

interface RawBacklinkRow {
  id: string;
  message_id: string;
  conversation_id: string;
  thread_root_id: string | null;
  author_id: string;
  source: string;
  created_at: Date;
  created_at_iso: string;
  message_text: string;
  conversation_type: string;
  conversation_title: string | null;
  conversation_project_id: string | null;
  conversation_task_id: string | null;
  conversation_letter_id: string | null;
  conversation_node_id: string | null;
}

/**
 * Репозиторий чтения «Обратных ссылок» (#1395, Р8):
 * Замок 2 приватности зашит прямо в SQL (`mem.conversation_id = ANY($readableIds::uuid[])`)
 * и абсолютно идентичен для `countVisible` и `listVisible`.
 */
@Injectable()
export class BacklinksRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Количество видимых зрителю обратных ссылок на целевую сущность. */
  async countVisible(
    entityKind: EntityMentionKind,
    entityId: string,
    readableConversationIds: readonly string[],
  ): Promise<number> {
    if (readableConversationIds.length === 0) return 0;
    const rows = await this.prisma.$queryRaw<Array<{ cnt: number }>>(Prisma.sql`
      SELECT COUNT(*)::int AS cnt
      FROM message_entity_mentions mem
      JOIN messages m ON m.id = mem.message_id
      WHERE mem.entity_kind = ${entityKind}
        AND mem.entity_id = ${entityId}::uuid
        AND mem.conversation_id = ANY(${[...readableConversationIds]}::uuid[])
        AND m.deleted_at IS NULL
        AND NOT m.obliterated
    `);
    return rows[0]?.cnt ?? 0;
  }

  /** Курсорная страница видимых обратных ссылок (новые сверху, keyset по `(created_at, message_id)`). */
  async listVisible(
    entityKind: EntityMentionKind,
    entityId: string,
    readableConversationIds: readonly string[],
    opts: { cursor: BacklinkCursor | null; limit: number },
  ): Promise<{ rows: BacklinkQueryRow[]; hasMore: boolean }> {
    if (readableConversationIds.length === 0) return { rows: [], hasMore: false };
    const cursorClause = opts.cursor
      ? Prisma.sql`AND (mem.created_at, mem.message_id) < (${opts.cursor.createdAt}::timestamptz, ${opts.cursor.messageId}::uuid)`
      : Prisma.empty;
    const take = opts.limit + 1;

    const raw = await this.prisma.$queryRaw<RawBacklinkRow[]>(Prisma.sql`
      SELECT
        mem.id,
        mem.message_id,
        mem.conversation_id,
        mem.thread_root_id,
        mem.author_id,
        mem.source,
        mem.created_at,
        to_char(mem.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso,
        m.text AS message_text,
        c.type AS conversation_type,
        c.title AS conversation_title,
        c.project_id AS conversation_project_id,
        c.task_id AS conversation_task_id,
        c.letter_id AS conversation_letter_id,
        c.node_id AS conversation_node_id
      FROM message_entity_mentions mem
      JOIN messages m ON m.id = mem.message_id
      JOIN conversations c ON c.id = mem.conversation_id
      WHERE mem.entity_kind = ${entityKind}
        AND mem.entity_id = ${entityId}::uuid
        AND mem.conversation_id = ANY(${[...readableConversationIds]}::uuid[])
        AND m.deleted_at IS NULL
        AND NOT m.obliterated
        ${cursorClause}
      ORDER BY mem.created_at DESC, mem.message_id DESC
      LIMIT ${take}
    `);

    const hasMore = raw.length > opts.limit;
    const slice = hasMore ? raw.slice(0, opts.limit) : raw;
    return {
      hasMore,
      rows: slice.map((r) => ({
        id: r.id,
        messageId: r.message_id,
        conversationId: r.conversation_id,
        threadRootId: r.thread_root_id,
        authorId: r.author_id,
        source: (r.source === 'ai_suggested' ? 'ai_suggested' : 'manual') as EntityMentionSource,
        createdAt: r.created_at,
        createdAtIso: r.created_at_iso,
        messageText: r.message_text,
        conversationType: r.conversation_type as ConversationType,
        conversationTitle: r.conversation_title,
        conversationProjectId: r.conversation_project_id,
        conversationTaskId: r.conversation_task_id,
        conversationLetterId: r.conversation_letter_id,
        conversationNodeId: r.conversation_node_id,
      })),
    };
  }

  /** Собеседники личных чатов (`direct`) для вычисления человекочитаемого заголовка «Имя собеседника / Заметки». */
  async directPeerIds(
    conversationIds: readonly string[],
    viewerId: string,
  ): Promise<Map<string, string | null>> {
    const out = new Map<string, string | null>();
    if (conversationIds.length === 0) return out;
    const members = await this.prisma.conversationMember.findMany({
      where: { conversationId: { in: [...new Set(conversationIds)] } },
      select: { conversationId: true, userId: true },
    });
    for (const id of conversationIds) out.set(id, null);
    for (const row of members) {
      if (row.userId !== viewerId) {
        out.set(row.conversationId, row.userId);
      }
    }
    return out;
  }
}
