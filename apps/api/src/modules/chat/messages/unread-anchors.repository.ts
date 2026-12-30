import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  ConversationUnreadAnchors,
  UnreadMentionAnchor,
  UnreadReactionAnchor,
} from '@nodus/contracts';
import { Prisma } from '../../../generated/prisma/client.js';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { MENTION_OR_REPLY_PREDICATE } from '../conversations/conversations-list.select.js';
import { queryUnreadStateFor } from '../conversations/conversations-unread.helper.js';

/** Параметры записи новой непросмотренной реакции на сообщение автора (#1845). */
export interface RecordUnreadReactionParams {
  conversationId: string;
  messageId: string;
  threadRootId: string | null;
  recipientId: string;
  reactorId: string;
  emoji: string;
  messageSeq: bigint;
}

/**
 * Репозиторий якорей непрочитанных упоминаний и непросмотренных реакций (#1845):
 * - компактная таблица `unread_message_reactions` (модель Bitrix24 anchors);
 * - хронологический список якорей `GET /chat/conversations/:id/unread-anchors`;
 * - гашение реакций по списку сообщений или по всей беседе/треду;
 * - сброс упоминаний через `conversation_members.mentions_read_seq` без сдвига `last_feed_read_seq`.
 */
@Injectable()
export class UnreadAnchorsRepository {
  constructor(private readonly prisma: PrismaService) {}

  private client(tx?: TransactionClient): PrismaService | TransactionClient {
    return tx ?? this.prisma;
  }

  /** Записывает непросмотренную реакцию (идемпотентно) и возвращает обновлённый счётчик автора в беседе. */
  async recordUnreadReaction(
    params: RecordUnreadReactionParams,
    tx: TransactionClient,
  ): Promise<number> {
    if (params.recipientId === params.reactorId) return 0;
    await tx.$executeRaw(Prisma.sql`
      INSERT INTO unread_message_reactions (
        id, conversation_id, message_id, thread_root_id,
        recipient_id, reactor_id, emoji, message_seq
      )
      VALUES (
        ${randomUUID()}::uuid,
        ${params.conversationId}::uuid,
        ${params.messageId}::uuid,
        ${params.threadRootId}::uuid,
        ${params.recipientId}::uuid,
        ${params.reactorId}::uuid,
        ${params.emoji},
        ${params.messageSeq.toString()}::bigint
      )
      ON CONFLICT (message_id, reactor_id, emoji) DO NOTHING
    `);
    return this.countUnreadReactions(params.conversationId, params.recipientId, tx);
  }

  /** Удаляет непросмотренную реакцию при снятии и возвращает обновлённый счётчик автора в беседе. */
  async removeUnreadReaction(
    conversationId: string,
    messageId: string,
    reactorId: string,
    emoji: string,
    recipientId: string,
    tx: TransactionClient,
  ): Promise<number> {
    await tx.$executeRaw(Prisma.sql`
      DELETE FROM unread_message_reactions
      WHERE message_id = ${messageId}::uuid
        AND reactor_id = ${reactorId}::uuid
        AND emoji = ${emoji}
    `);
    if (recipientId === reactorId) return 0;
    return this.countUnreadReactions(conversationId, recipientId, tx);
  }

  /** Точное число непросмотренных живых реакций получателя в беседе. */
  async countUnreadReactions(
    conversationId: string,
    recipientId: string,
    tx?: TransactionClient,
  ): Promise<number> {
    const client = this.client(tx);
    const rows = await client.$queryRaw<{ count: number }[]>(Prisma.sql`
      SELECT COUNT(*)::int AS count
      FROM unread_message_reactions ur
      JOIN messages m ON m.id = ur.message_id
      WHERE ur.recipient_id = ${recipientId}::uuid
        AND ur.conversation_id = ${conversationId}::uuid
        AND m.deleted_at IS NULL
        AND NOT m.obliterated
    `);
    return rows[0]?.count ?? 0;
  }

  /** Число непросмотренных реакций по тредам беседы (для сердечка на `ThreadStrip` поста-корня). */
  async threadReactionCounts(
    conversationId: string,
    recipientId: string,
  ): Promise<Map<string, number>> {
    const rows = await this.prisma.$queryRaw<{ threadRootId: string; count: number }[]>(Prisma.sql`
      SELECT ur.thread_root_id AS "threadRootId", COUNT(*)::int AS count
      FROM unread_message_reactions ur
      JOIN messages m ON m.id = ur.message_id
      WHERE ur.recipient_id = ${recipientId}::uuid
        AND ur.conversation_id = ${conversationId}::uuid
        AND ur.thread_root_id IS NOT NULL
        AND m.deleted_at IS NULL
        AND NOT m.obliterated
      GROUP BY ur.thread_root_id
    `);
    return new Map(rows.map((r) => [r.threadRootId, r.count]));
  }

  /** Полная очередь якорей беседы (упоминания + реакции) в хронологическом порядке (старые первыми). */
  async listAnchors(conversationId: string, userId: string): Promise<ConversationUnreadAnchors> {
    const [mentionRows, reactionRows] = await Promise.all([
      this.listMentionAnchorsSafe(conversationId, userId),
      this.prisma.$queryRaw<
        { messageId: string; seq: bigint; threadRootId: string | null; count: number }[]
      >(Prisma.sql`
        SELECT
          ur.message_id AS "messageId",
          MIN(ur.message_seq) AS seq,
          ur.thread_root_id AS "threadRootId",
          COUNT(*)::int AS count
        FROM unread_message_reactions ur
        JOIN messages m ON m.id = ur.message_id
        WHERE ur.recipient_id = ${userId}::uuid
          AND ur.conversation_id = ${conversationId}::uuid
          AND m.deleted_at IS NULL
          AND NOT m.obliterated
        GROUP BY ur.message_id, ur.thread_root_id
        ORDER BY MIN(ur.message_seq) ASC
        LIMIT 500
      `),
    ]);

    const mentions: UnreadMentionAnchor[] = mentionRows.map((r) => ({
      messageId: r.messageId,
      seq: Number(r.seq),
      threadRootId: r.threadRootId,
    }));
    const reactions: UnreadReactionAnchor[] = reactionRows.map((r) => ({
      messageId: r.messageId,
      seq: Number(r.seq),
      threadRootId: r.threadRootId,
      count: r.count,
    }));
    const unreadReactionsCount = reactions.reduce((sum, item) => sum + item.count, 0);
    return {
      mentions,
      reactions,
      unreadReactionsCount,
      unreadMentionsCount: mentions.length,
    };
  }

  /** Безопасный параметризованный запрос якорей упоминаний без строковых подстановок. */
  async listMentionAnchorsSafe(
    conversationId: string,
    userId: string,
  ): Promise<{ messageId: string; seq: bigint; threadRootId: string | null }[]> {
    const predicate = MENTION_OR_REPLY_PREDICATE(userId);
    return this.prisma.$queryRaw<
      { messageId: string; seq: bigint; threadRootId: string | null }[]
    >(Prisma.sql`
      SELECT anchor.id AS "messageId", anchor.seq, anchor.thread_root_id AS "threadRootId"
      FROM (
        SELECT um.id, um.seq, um.thread_root_id
        FROM conversation_members cm
        JOIN conversations c ON c.id = cm.conversation_id
        JOIN messages um ON um.conversation_id = c.id
        WHERE cm.conversation_id = ${conversationId}::uuid
          AND cm.user_id = ${userId}::uuid
          AND um.thread_root_id IS NULL
          AND um.seq > GREATEST(cm.last_feed_read_seq, cm.mentions_read_seq)
          AND um.author_id <> ${userId}::uuid
          AND um.kind <> 'system'
          AND um.deleted_at IS NULL
          AND NOT um.obliterated
          AND ${predicate}
        UNION ALL
        SELECT um.id, um.seq, um.thread_root_id
        FROM conversation_members cm
        JOIN conversations c ON c.id = cm.conversation_id
        JOIN thread_participants tp ON tp.user_id = cm.user_id
        JOIN messages root ON root.id = tp.thread_root_id AND root.conversation_id = c.id
        JOIN messages um ON um.conversation_id = c.id
          AND um.thread_root_id = tp.thread_root_id
        WHERE cm.conversation_id = ${conversationId}::uuid
          AND cm.user_id = ${userId}::uuid
          AND um.seq > GREATEST(tp.last_read_seq, cm.mentions_read_seq, tp.mentions_read_seq)
          AND um.author_id <> ${userId}::uuid
          AND um.kind <> 'system'
          AND um.deleted_at IS NULL
          AND NOT um.obliterated
          AND ${predicate}
      ) anchor
      ORDER BY anchor.seq ASC
      LIMIT 500
    `);
  }

  /** Гасит непросмотренные реакции по списку сообщений или целиком по беседе/треду. */
  async markReactionsRead(
    conversationId: string,
    recipientId: string,
    options: { messageIds?: readonly string[]; all?: boolean; threadRootId?: string | null },
    tx: TransactionClient,
  ): Promise<{ clearedCount: number; unreadReactionsCount: number }> {
    let clearedCount = 0;
    if (options.all) {
      if (options.threadRootId) {
        clearedCount = await tx.$executeRaw(Prisma.sql`
          DELETE FROM unread_message_reactions
          WHERE recipient_id = ${recipientId}::uuid
            AND conversation_id = ${conversationId}::uuid
            AND thread_root_id = ${options.threadRootId}::uuid
        `);
      } else {
        clearedCount = await tx.$executeRaw(Prisma.sql`
          DELETE FROM unread_message_reactions
          WHERE recipient_id = ${recipientId}::uuid
            AND conversation_id = ${conversationId}::uuid
        `);
      }
    } else if (options.messageIds && options.messageIds.length > 0) {
      clearedCount = await tx.$executeRaw(Prisma.sql`
        DELETE FROM unread_message_reactions
        WHERE recipient_id = ${recipientId}::uuid
          AND conversation_id = ${conversationId}::uuid
          AND message_id = ANY(${[...options.messageIds]}::uuid[])
      `);
    }
    const unreadReactionsCount = await this.countUnreadReactions(conversationId, recipientId, tx);
    return { clearedCount, unreadReactionsCount };
  }

  /**
   * Сбрасывает непрочитанные упоминания без сдвига `last_feed_read_seq` (#1845):
   * - при `threadRootId` двигает только `thread_participants.mentions_read_seq` этого треда
   *   и возвращает фактический остаток упоминаний по всей беседе;
   * - без `threadRootId` сдвигает `conversation_members.mentions_read_seq` до `c.last_seq`.
   */
  async markMentionsRead(
    conversationId: string,
    userId: string,
    tx: TransactionClient,
    threadRootId?: string | null,
  ): Promise<number> {
    if (threadRootId) {
      await tx.$executeRaw(Prisma.sql`
        UPDATE thread_participants tp
        SET mentions_read_seq = GREATEST(
          tp.mentions_read_seq,
          COALESCE((
            SELECT MAX(m.seq)
            FROM messages m
            WHERE m.conversation_id = ${conversationId}::uuid
              AND m.thread_root_id = ${threadRootId}::uuid
          ), 0)
        )
        WHERE tp.thread_root_id = ${threadRootId}::uuid
          AND tp.user_id = ${userId}::uuid
      `);
      const state = await queryUnreadStateFor(tx, conversationId, userId);
      return state.unreadMentionsCount;
    }
    await tx.$executeRaw(Prisma.sql`
      UPDATE conversation_members cm
      SET mentions_read_seq = GREATEST(cm.mentions_read_seq, c.last_seq),
          updated_at = now()
      FROM conversations c
      WHERE cm.conversation_id = c.id
        AND cm.conversation_id = ${conversationId}::uuid
        AND cm.user_id = ${userId}::uuid
        AND cm.mentions_read_seq < c.last_seq
    `);
    return 0;
  }

  /** Чистит непросмотренные реакции при мягком/бесследном удалении сообщений. */
  async deleteByMessageIds(messageIds: readonly string[], tx: TransactionClient): Promise<void> {
    if (messageIds.length === 0) return;
    await tx.$executeRaw(Prisma.sql`
      DELETE FROM unread_message_reactions
      WHERE message_id = ANY(${[...messageIds]}::uuid[])
    `);
  }
}
