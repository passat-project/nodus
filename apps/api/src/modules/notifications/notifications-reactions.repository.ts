import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';

import { PrismaService } from '../../core/database/prisma.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';

/**
 * SQL-операции журнала уведомлений по жизненному циклу реакций и упоминаний (#1845):
 * вынесено из `NotificationsRepository` по инварианту I5 (один файл = одна ответственность).
 */
@Injectable()
export class NotificationsReactionsRepository {
  constructor(private readonly prisma: PrismaService) {}

  private client(tx?: TransactionClient): PrismaService | TransactionClient {
    return tx ?? this.prisma;
  }

  /**
   * При снятии реакции до прочтения (`chat.reaction_removed`) удаляет непрочитанное
   * уведомление этого актора/эмодзи, чтобы не улетел «призрачный» Web Push и не
   * зависла лишняя строка в колокольчике (#1845).
   * Использует буквальный `starts_with` без wildcard-интерпретации `%`/`_`/`\`.
   */
  async deleteUnreadReaction(
    userId: string,
    messageId: string,
    actorId: string,
    emoji: string,
    tx?: TransactionClient,
  ): Promise<string[]> {
    const client = this.client(tx);
    const prefix = `${emoji} `;
    const rows = await client.$queryRaw<{ id: string }[]>(Prisma.sql`
      DELETE FROM notifications
      WHERE user_id = ${userId}::uuid
        AND kind = 'chat.reaction'
        AND message_id = ${messageId}::uuid
        AND actor_id = ${actorId}::uuid
        AND read_at IS NULL
        AND (preview = ${emoji} OR starts_with(preview, ${prefix}))
      RETURNING id
    `);
    return rows.map((r) => r.id);
  }

  /**
   * Гасит непрочитанные `chat.reaction` в журнале уведомлений при просмотре
   * сообщений в вьюпорте или ПКМ «Отметить все реакции прочитанными» (`chat.reactions_read`).
   * Предикат `source_id = conversationId` задействует partial-индекс `(user_id, source_id, source_seq)`.
   */
  async markReactionsRead(
    userId: string,
    conversationId: string,
    options: { messageIds?: readonly string[]; all?: boolean; threadRootId?: string | null },
    tx?: TransactionClient,
  ): Promise<string[]> {
    const client = this.client(tx);
    if (options.all) {
      const threadClause = options.threadRootId
        ? Prisma.sql`AND thread_root_id = ${options.threadRootId}::uuid`
        : Prisma.empty;
      const rows = await client.$queryRaw<{ id: string }[]>(Prisma.sql`
        UPDATE notifications
        SET read_at = now()
        WHERE user_id = ${userId}::uuid
          AND source_id = ${conversationId}::uuid
          AND kind = 'chat.reaction'
          AND conversation_id = ${conversationId}::uuid
          AND read_at IS NULL
          ${threadClause}
        RETURNING id
      `);
      return rows.map((r) => r.id);
    }
    if (!options.messageIds || options.messageIds.length === 0) return [];
    const rows = await client.$queryRaw<{ id: string }[]>(Prisma.sql`
      UPDATE notifications
      SET read_at = now()
      WHERE user_id = ${userId}::uuid
        AND source_id = ${conversationId}::uuid
        AND kind = 'chat.reaction'
        AND conversation_id = ${conversationId}::uuid
        AND message_id = ANY(${[...options.messageIds]}::uuid[])
        AND read_at IS NULL
      RETURNING id
    `);
    return rows.map((r) => r.id);
  }

  /**
   * Гасит непрочитанные `chat.mention` в журнале уведомлений при ПКМ-сбросе
   * «Отметить все упоминания прочитанными» (`chat.mentions_read`).
   */
  async markMentionsRead(
    userId: string,
    conversationId: string,
    threadRootId?: string | null,
    tx?: TransactionClient,
  ): Promise<string[]> {
    const client = this.client(tx);
    const threadClause = threadRootId
      ? Prisma.sql`AND thread_root_id = ${threadRootId}::uuid`
      : Prisma.empty;
    const rows = await client.$queryRaw<{ id: string }[]>(Prisma.sql`
      UPDATE notifications
      SET read_at = now()
      WHERE user_id = ${userId}::uuid
        AND source_id = ${conversationId}::uuid
        AND kind = 'chat.mention'
        AND conversation_id = ${conversationId}::uuid
        AND read_at IS NULL
        ${threadClause}
      RETURNING id
    `);
    return rows.map((r) => r.id);
  }
}
