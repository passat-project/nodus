import { Injectable } from '@nestjs/common';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/**
 * Репозиторий личных отметок прослушивания голосовых сообщений (#1172):
 * таблица `message_voice_listens` с составным ключом `(message_id, user_id)`.
 */
@Injectable()
export class VoiceListenRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Идемпотентно отмечает голосовое сообщение прослушанным для пользователя.
   * Возвращает `true`, если отметка поставлена впервые (нужно событие outbox),
   * и `false`, если пользователь уже прослушивал это сообщение ранее.
   */
  async markListened(messageId: string, userId: string, tx?: TransactionClient): Promise<boolean> {
    const client = tx ?? this.prisma;
    const rows = await client.$queryRaw<{ messageId: string }[]>(Prisma.sql`
      INSERT INTO message_voice_listens (message_id, user_id)
      VALUES (${messageId}::uuid, ${userId}::uuid)
      ON CONFLICT (message_id, user_id) DO NOTHING
      RETURNING message_id AS "messageId"
    `);
    return rows.length > 0;
  }

  /**
   * Батч-проверка прослушанных голосовых для страницы ленты сообщений:
   * один запрос на всю страницу, возвращает множество `messageId`.
   */
  async listenedMessageIds(userId: string, messageIds: string[]): Promise<Set<string>> {
    if (messageIds.length === 0) return new Set();
    const rows = await this.prisma.$queryRaw<{ messageId: string }[]>(Prisma.sql`
      SELECT message_id AS "messageId"
      FROM message_voice_listens
      WHERE user_id = ${userId}::uuid AND message_id = ANY(${messageIds}::uuid[])
    `);
    return new Set(rows.map((row) => row.messageId));
  }
}
