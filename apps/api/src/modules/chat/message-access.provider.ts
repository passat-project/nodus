import { Injectable } from '@nestjs/common';
import type { UnreadBuckets } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { queryTaskUnreadBuckets } from './conversations/conversations-unread.helper.js';
import type { ChatMessageAccess, ChatMessageSnapshot } from './message-access.port.js';

const EXCERPT_MAX = 160;

/** Число живых вложений-файлов/изображений/видео сообщения (стикеры — нет). */
const ATTACHMENT_COUNT = Prisma.sql`(
  SELECT count(*)::int FROM message_attachments ma
  WHERE ma.message_id = m.id AND ma.kind IN ('image', 'video', 'file')
)`;

/** id живых вложений сообщения — выбор файлов итога по каждому файлу (#965). */
const ATTACHMENT_IDS = Prisma.sql`ARRAY(
  SELECT ma.id FROM message_attachments ma
  WHERE ma.message_id = m.id AND ma.kind IN ('image', 'video', 'file')
)`;

/** Реализация read-порта доступа к сообщению (таблицы чата — только здесь). */
@Injectable()
export class MessageAccessProvider implements ChatMessageAccess {
  constructor(private readonly prisma: PrismaService) {}

  private client(tx?: TransactionClient): PrismaService | TransactionClient {
    return tx ?? this.prisma;
  }

  async snapshot(messageId: string, userId: string): Promise<ChatMessageSnapshot | null> {
    const rows = await this.prisma.$queryRaw<
      {
        id: string;
        conversation_id: string;
        title: string | null;
        text: string;
        attachment_count: number;
        attachment_ids: string[];
      }[]
    >(Prisma.sql`
      SELECT m.id, m.conversation_id, c.title, m.text, ${ATTACHMENT_COUNT} AS attachment_count,
        ${ATTACHMENT_IDS} AS attachment_ids
      FROM messages m
      JOIN conversations c ON c.id = m.conversation_id
      JOIN conversation_members cm ON cm.conversation_id = m.conversation_id
        AND cm.user_id = ${userId}::uuid
      WHERE m.id = ${messageId}::uuid AND m.deleted_at IS NULL AND NOT m.obliterated
    `);
    const row = rows[0];
    if (!row) return null;
    return this.toSnapshot(row);
  }

  async taskDiscussion(conversationId: string): Promise<{ taskId: string; count: number } | null> {
    const rows = await this.prisma.$queryRaw<{ task_id: string; count: number }[]>(Prisma.sql`
      SELECT c.task_id,
        (SELECT count(*)::int FROM messages m
          WHERE m.conversation_id = c.id
            AND m.kind IN ('text', 'poll')
            AND m.deleted_at IS NULL
            AND NOT m.obliterated) AS count
      FROM conversations c
      WHERE c.id = ${conversationId}::uuid AND c.type = 'task' AND c.task_id IS NOT NULL
    `);
    const row = rows[0];
    return row ? { taskId: row.task_id, count: row.count } : null;
  }

  async taskMessages(
    taskId: string,
    messageIds: readonly string[],
    userId: string,
    tx?: TransactionClient,
  ): Promise<ChatMessageSnapshot[]> {
    if (messageIds.length === 0) return [];
    const rows = await this.client(tx).$queryRaw<
      {
        id: string;
        conversation_id: string;
        title: string | null;
        text: string;
        attachment_count: number;
        attachment_ids: string[];
      }[]
    >(Prisma.sql`
      SELECT m.id, m.conversation_id, c.title, m.text, ${ATTACHMENT_COUNT} AS attachment_count,
        ${ATTACHMENT_IDS} AS attachment_ids
      FROM messages m
      JOIN conversations c ON c.id = m.conversation_id
      JOIN conversation_members cm ON cm.conversation_id = m.conversation_id
        AND cm.user_id = ${userId}::uuid
      WHERE c.type = 'task' AND c.task_id = ${taskId}::uuid
        AND m.id = ANY(${[...messageIds]}::uuid[])
        AND m.deleted_at IS NULL AND NOT m.obliterated
      ORDER BY m.seq ASC
    `);
    return rows.map((row) => this.toSnapshot(row));
  }

  async countAttachments(messageIds: readonly string[], tx?: TransactionClient): Promise<number> {
    if (messageIds.length === 0) return 0;
    const rows = await this.client(tx).$queryRaw<{ count: number }[]>(Prisma.sql`
      SELECT count(*)::int AS count
      FROM message_attachments ma
      JOIN messages m ON m.id = ma.message_id
      WHERE ma.message_id = ANY(${[...messageIds]}::uuid[])
        AND ma.kind IN ('image', 'video', 'file')
        AND m.deleted_at IS NULL AND NOT m.obliterated
    `);
    return rows[0]?.count ?? 0;
  }

  async countResultAttachments(
    taskId: string,
    messageIds: readonly string[],
    attachmentIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<number> {
    if (messageIds.length === 0) return 0;
    const selected = [...attachmentIds];
    const rows = await this.client(tx).$queryRaw<{ count: number }[]>(Prisma.sql`
      SELECT count(*)::int AS count
      FROM message_attachments ma
      JOIN messages m ON m.id = ma.message_id
      JOIN conversations c ON c.id = m.conversation_id
      WHERE c.type = 'task' AND c.task_id = ${taskId}::uuid
        AND ma.message_id = ANY(${[...messageIds]}::uuid[])
        AND ma.kind IN ('image', 'video', 'file')
        AND m.deleted_at IS NULL AND NOT m.obliterated
        AND (
          ma.id = ANY(${selected}::uuid[])
          OR NOT EXISTS (
            SELECT 1 FROM message_attachments chosen
            WHERE chosen.message_id = ma.message_id
              AND chosen.id = ANY(${selected}::uuid[])
              AND chosen.kind IN ('image', 'video', 'file')
          )
        )
    `);
    return rows[0]?.count ?? 0;
  }

  /**
   * Батчевый подсчёт непрочитанных сообщений чатов задач (`O(N + M)` без коррелированного
   * `SubPlan` по `thread_participants`): треды пользователя группируются один раз в CTE
   * и присоединяются через `LEFT JOIN`, а лента считается только при `c.last_seq > cm.last_feed_read_seq` (#2028).
   */
  async taskUnreadCounts(
    taskIds: readonly string[],
    userId: string,
    tx?: TransactionClient,
  ): Promise<Map<string, number>> {
    const unique = [...new Set(taskIds)];
    if (unique.length === 0) return new Map();
    const rows = await this.client(tx).$queryRaw<{ task_id: string; unread_count: number }[]>(
      Prisma.sql`
        WITH target_convs AS (
          SELECT c.id, c.task_id, c.last_seq, cm.last_feed_read_seq
          FROM conversations c
          JOIN conversation_members cm
            ON cm.conversation_id = c.id
            AND cm.user_id = ${userId}::uuid
          WHERE c.type = 'task'
            AND c.task_id = ANY(${unique}::uuid[])
        ),
        thread_unread AS (
          SELECT c.id AS conversation_id, count(*)::int AS cnt
          FROM thread_participants tp
          JOIN messages root ON root.id = tp.thread_root_id
          JOIN target_convs c
            ON c.id = root.conversation_id
            AND c.last_seq > tp.last_read_seq
          JOIN messages m
            ON m.conversation_id = c.id
            AND m.thread_root_id = tp.thread_root_id
            AND m.seq > tp.last_read_seq
          WHERE tp.user_id = ${userId}::uuid
            AND m.author_id <> ${userId}::uuid
            AND m.kind IN ('text', 'poll')
            AND m.deleted_at IS NULL
            AND NOT m.obliterated
          GROUP BY c.id
        )
        SELECT
          c.task_id,
          (
            CASE
              WHEN c.last_seq > c.last_feed_read_seq THEN (
                SELECT count(*)::int
                FROM messages m
                WHERE m.conversation_id = c.id
                  AND m.thread_root_id IS NULL
                  AND m.seq > c.last_feed_read_seq
                  AND m.author_id <> ${userId}::uuid
                  AND m.kind IN ('text', 'poll')
                  AND m.deleted_at IS NULL
                  AND NOT m.obliterated
              )
              ELSE 0
            END
            + COALESCE(tu.cnt, 0)
          )::int AS unread_count
        FROM target_convs c
        LEFT JOIN thread_unread tu ON tu.conversation_id = c.id
      `,
    );
    const map = new Map<string, number>();
    for (const row of rows) {
      if (row.unread_count > 0) map.set(row.task_id, row.unread_count);
    }
    return map;
  }

  /** Батчевый подсчёт 4-уровневых непрочитанных чатов задач через `UNREAD_BUCKETS_LATERAL` (#2068). */
  taskUnreadBuckets(
    taskIds: readonly string[],
    userId: string,
    tx?: TransactionClient,
  ): Promise<Map<string, UnreadBuckets>> {
    return queryTaskUnreadBuckets(this.client(tx), taskIds, userId);
  }

  /**
   * Список `taskId` незакрытых задач с хотя бы одним непрочитанным сообщением текущего пользователя (#2028).
   * Вместо `OR EXISTS` (квадратичный `SubPlan` на каждую задачу) разделён на `UNION`:
   * ветка 1 проверяет ленту, ветка 2 стартует один раз от `thread_participants` пользователя (`O(N + M)`).
   */
  async unreadTaskIds(userId: string, tx?: TransactionClient): Promise<string[]> {
    const rows = await this.client(tx).$queryRaw<{ task_id: string }[]>(Prisma.sql`
      SELECT c.task_id
      FROM conversation_members cm
      JOIN conversations c ON c.id = cm.conversation_id
      WHERE cm.user_id = ${userId}::uuid
        AND c.type = 'task'
        AND c.task_id IS NOT NULL
        AND c.entity_closed = false
        AND c.last_seq > cm.last_feed_read_seq
        AND EXISTS (
          SELECT 1
          FROM messages m
          WHERE m.conversation_id = c.id
            AND m.thread_root_id IS NULL
            AND m.seq > cm.last_feed_read_seq
            AND m.author_id <> ${userId}::uuid
            AND m.kind IN ('text', 'poll')
            AND m.deleted_at IS NULL
            AND NOT m.obliterated
        )
      UNION
      SELECT c.task_id
      FROM thread_participants tp
      JOIN messages root ON root.id = tp.thread_root_id
      JOIN conversations c
        ON c.id = root.conversation_id
        AND c.type = 'task'
        AND c.task_id IS NOT NULL
        AND c.entity_closed = false
        AND c.last_seq > tp.last_read_seq
      JOIN conversation_members cm
        ON cm.conversation_id = c.id
        AND cm.user_id = ${userId}::uuid
      WHERE tp.user_id = ${userId}::uuid
        AND EXISTS (
          SELECT 1
          FROM messages m
          WHERE m.conversation_id = c.id
            AND m.thread_root_id = tp.thread_root_id
            AND m.seq > tp.last_read_seq
            AND m.author_id <> ${userId}::uuid
            AND m.kind IN ('text', 'poll')
            AND m.deleted_at IS NULL
            AND NOT m.obliterated
        )
    `);
    return rows.map((row) => row.task_id);
  }

  private toSnapshot(row: {
    id: string;
    conversation_id: string;
    title: string | null;
    text: string;
    attachment_count: number;
    attachment_ids: string[];
  }): ChatMessageSnapshot {
    const text = row.text.trim();
    return {
      messageId: row.id,
      conversationId: row.conversation_id,
      conversationTitle: row.title,
      excerpt: text.length > EXCERPT_MAX ? `${text.slice(0, EXCERPT_MAX - 1)}…` : text,
      attachmentCount: row.attachment_count,
      attachmentIds: row.attachment_ids,
    };
  }
}
