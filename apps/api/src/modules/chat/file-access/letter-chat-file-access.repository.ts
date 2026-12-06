import { Injectable } from '@nestjs/common';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/**
 * Письма, к беседам которых (`conversations.type = 'letter'`) приложен файл (#1250, ADR-0050).
 * Используется контрибьютором `LetterChatConfidentialFileAccess` для блокировки
 * OCR и чтения текста ИИ у вложений из чатов конфиденциальных писем (I3/I6).
 */
@Injectable()
export class LetterChatFileAccessRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Возвращает уникальные `letterId` бесед писем, где файл приложен к сообщению. */
  async letterIdsByFileId(fileId: string, tx?: TransactionClient): Promise<string[]> {
    const rows = await (tx ?? this.prisma).$queryRaw<{ letterId: string }[]>(Prisma.sql`
      SELECT DISTINCT c.letter_id AS "letterId"
      FROM message_attachments a
      JOIN messages m ON m.id = a.message_id
      JOIN conversations c ON c.id = m.conversation_id
      WHERE a.file_id = ${fileId}::uuid
        AND a.message_id IS NOT NULL
        AND c.type = 'letter'
        AND c.letter_id IS NOT NULL
    `);
    return rows.map((row) => row.letterId);
  }

  /** Возвращает уникальные `taskId` бесед задач, где файл приложен к сообщению (ADR-0050, #1264). */
  async taskIdsByFileId(fileId: string, tx?: TransactionClient): Promise<string[]> {
    const rows = await (tx ?? this.prisma).$queryRaw<{ taskId: string }[]>(Prisma.sql`
      SELECT DISTINCT c.task_id AS "taskId"
      FROM message_attachments a
      JOIN messages m ON m.id = a.message_id
      JOIN conversations c ON c.id = m.conversation_id
      WHERE a.file_id = ${fileId}::uuid
        AND a.message_id IS NOT NULL
        AND c.type = 'task'
        AND c.task_id IS NOT NULL
    `);
    return rows.map((row) => row.taskId);
  }
}
