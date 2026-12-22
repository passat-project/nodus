import { Injectable } from '@nestjs/common';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/**
 * Связь файлов вложений чата с письмами (`conversations.type = 'letter'`) и
 * задачами (`conversations.type = 'task'`, #1250, #1264, ADR-0050).
 * Используется контрибьюторами доступа (`LetterChatConfidentialFileAccess`,
 * `TaskChatConfidentialFileAccess`) и обработчиком `ChatConfidentialFilesHandler`
 * для блокировки OCR и очистки кэша текста at rest (I3/I6).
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

  /** Возвращает уникальные `fileId` всех вложений сообщений в беседе указанного письма (ADR-0050). */
  async fileIdsByLetterId(letterId: string, tx?: TransactionClient): Promise<string[]> {
    const rows = await (tx ?? this.prisma).$queryRaw<{ fileId: string }[]>(Prisma.sql`
      SELECT DISTINCT a.file_id AS "fileId"
      FROM message_attachments a
      JOIN messages m ON m.id = a.message_id
      JOIN conversations c ON c.id = m.conversation_id
      WHERE c.type = 'letter'
        AND c.letter_id = ${letterId}::uuid
        AND a.message_id IS NOT NULL
    `);
    return rows.map((row) => row.fileId);
  }

  /** Возвращает уникальные `fileId` всех вложений сообщений в беседе указанной задачи (ADR-0050). */
  async fileIdsByTaskId(taskId: string, tx?: TransactionClient): Promise<string[]> {
    const rows = await (tx ?? this.prisma).$queryRaw<{ fileId: string }[]>(Prisma.sql`
      SELECT DISTINCT a.file_id AS "fileId"
      FROM message_attachments a
      JOIN messages m ON m.id = a.message_id
      JOIN conversations c ON c.id = m.conversation_id
      WHERE c.type = 'task'
        AND c.task_id = ${taskId}::uuid
        AND a.message_id IS NOT NULL
    `);
    return rows.map((row) => row.fileId);
  }

  /** Возвращает уникальные `projectId` всех проектных бесед, где файл приложен к сообщению (ADR-0050, #1709). */
  async projectIdsByFileId(fileId: string, tx?: TransactionClient): Promise<string[]> {
    const rows = await (tx ?? this.prisma).$queryRaw<{ projectId: string }[]>(Prisma.sql`
      SELECT DISTINCT c.project_id AS "projectId"
      FROM message_attachments a
      JOIN messages m ON m.id = a.message_id
      JOIN conversations c ON c.id = m.conversation_id
      WHERE a.file_id = ${fileId}::uuid
        AND a.message_id IS NOT NULL
        AND c.project_id IS NOT NULL
    `);
    return rows.map((row) => row.projectId);
  }

  /** Батчево возвращает `fileId -> projectIds[]` проектных бесед, где приложены файлы (ADR-0050, #1709). */
  async projectIdsByFileIds(
    fileIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    if (fileIds.length === 0) return out;
    const rows = await (tx ?? this.prisma).$queryRaw<{ fileId: string; projectId: string }[]>(
      Prisma.sql`
        SELECT DISTINCT a.file_id AS "fileId", c.project_id AS "projectId"
        FROM message_attachments a
        JOIN messages m ON m.id = a.message_id
        JOIN conversations c ON c.id = m.conversation_id
        WHERE a.file_id = ANY(${fileIds}::uuid[])
          AND a.message_id IS NOT NULL
          AND c.project_id IS NOT NULL
      `,
    );
    for (const row of rows) {
      const list = out.get(row.fileId) ?? [];
      list.push(row.projectId);
      out.set(row.fileId, list);
    }
    return out;
  }

  /** Батчево возвращает `fileId -> letterIds[]` бесед писем (без N+1, W11-08, #1709). */
  async letterIdsByFileIds(
    fileIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    if (fileIds.length === 0) return out;
    const rows = await (tx ?? this.prisma).$queryRaw<{ fileId: string; letterId: string }[]>(
      Prisma.sql`
        SELECT DISTINCT a.file_id AS "fileId", c.letter_id AS "letterId"
        FROM message_attachments a
        JOIN messages m ON m.id = a.message_id
        JOIN conversations c ON c.id = m.conversation_id
        WHERE a.file_id = ANY(${fileIds}::uuid[])
          AND a.message_id IS NOT NULL
          AND c.type = 'letter'
          AND c.letter_id IS NOT NULL
      `,
    );
    for (const row of rows) {
      const list = out.get(row.fileId) ?? [];
      list.push(row.letterId);
      out.set(row.fileId, list);
    }
    return out;
  }

  /** Батчево возвращает `fileId -> taskIds[]` бесед задач (без N+1, W11-08, #1709). */
  async taskIdsByFileIds(
    fileIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    if (fileIds.length === 0) return out;
    const rows = await (tx ?? this.prisma).$queryRaw<{ fileId: string; taskId: string }[]>(
      Prisma.sql`
        SELECT DISTINCT a.file_id AS "fileId", c.task_id AS "taskId"
        FROM message_attachments a
        JOIN messages m ON m.id = a.message_id
        JOIN conversations c ON c.id = m.conversation_id
        WHERE a.file_id = ANY(${fileIds}::uuid[])
          AND a.message_id IS NOT NULL
          AND c.type = 'task'
          AND c.task_id IS NOT NULL
      `,
    );
    for (const row of rows) {
      const list = out.get(row.fileId) ?? [];
      list.push(row.taskId);
      out.set(row.fileId, list);
    }
    return out;
  }

  /** Возвращает уникальные `fileId` всех вложений сообщений проектных бесед указанного проекта (ADR-0050, #1709). */
  async fileIdsByProjectId(projectId: string, tx?: TransactionClient): Promise<string[]> {
    const rows = await (tx ?? this.prisma).$queryRaw<{ fileId: string }[]>(Prisma.sql`
      SELECT DISTINCT a.file_id AS "fileId"
      FROM message_attachments a
      JOIN messages m ON m.id = a.message_id
      JOIN conversations c ON c.id = m.conversation_id
      WHERE c.project_id = ${projectId}::uuid
        AND a.message_id IS NOT NULL
    `);
    return rows.map((row) => row.fileId);
  }

  /**
   * Проверяет, приложен ли файл к беседе с нарушенной ссылкой на сущность
   * (`letter` без `letter_id`, `task` без `task_id`, `project_chat`/`project_node` без `project_id`),
   * чтобы контрибьюторы ADR-0050 срабатывали fail-closed.
   */
  async hasOrphanEntityConversation(fileId: string, tx?: TransactionClient): Promise<boolean> {
    const rows = await (tx ?? this.prisma).$queryRaw<{ found: number }[]>(Prisma.sql`
      SELECT 1 AS found
      FROM message_attachments a
      JOIN messages m ON m.id = a.message_id
      JOIN conversations c ON c.id = m.conversation_id
      WHERE a.file_id = ${fileId}::uuid
        AND a.message_id IS NOT NULL
        AND (
          (c.type = 'letter' AND c.letter_id IS NULL)
          OR (c.type = 'task' AND c.task_id IS NULL)
          OR (c.type IN ('project_chat', 'project_node') AND c.project_id IS NULL)
        )
      LIMIT 1
    `);
    return rows.length > 0;
  }

  /** Батчево возвращает `fileId` вложений из бесед с нарушенной ссылкой на сущность (fail-closed, ADR-0050). */
  async orphanEntityConversationFileIds(
    fileIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Set<string>> {
    if (fileIds.length === 0) return new Set();
    const rows = await (tx ?? this.prisma).$queryRaw<{ fileId: string }[]>(Prisma.sql`
      SELECT DISTINCT a.file_id AS "fileId"
      FROM message_attachments a
      JOIN messages m ON m.id = a.message_id
      JOIN conversations c ON c.id = m.conversation_id
      WHERE a.file_id = ANY(${fileIds}::uuid[])
        AND a.message_id IS NOT NULL
        AND (
          (c.type = 'letter' AND c.letter_id IS NULL)
          OR (c.type = 'task' AND c.task_id IS NULL)
          OR (c.type IN ('project_chat', 'project_node') AND c.project_id IS NULL)
        )
    `);
    return new Set(rows.map((row) => row.fileId));
  }

  /** Сбрасывает расшифровки голосовых сообщений в беседе указанного письма (ADR-0050, #1711). */
  async clearVoiceTranscriptsByLetterId(letterId: string, tx?: TransactionClient): Promise<number> {
    return (tx ?? this.prisma).$executeRaw(Prisma.sql`
      UPDATE message_attachments a
      SET transcript_status = 'none', transcript_text = NULL
      FROM messages m
      JOIN conversations c ON c.id = m.conversation_id
      WHERE a.message_id = m.id
        AND a.kind = 'voice'
        AND c.type = 'letter'
        AND c.letter_id = ${letterId}::uuid
        AND (a.transcript_text IS NOT NULL OR COALESCE(a.transcript_status, 'none') <> 'none')
    `);
  }

  /** Сбрасывает расшифровки голосовых сообщений в беседе указанной задачи (ADR-0050, #1711). */
  async clearVoiceTranscriptsByTaskId(taskId: string, tx?: TransactionClient): Promise<number> {
    return (tx ?? this.prisma).$executeRaw(Prisma.sql`
      UPDATE message_attachments a
      SET transcript_status = 'none', transcript_text = NULL
      FROM messages m
      JOIN conversations c ON c.id = m.conversation_id
      WHERE a.message_id = m.id
        AND a.kind = 'voice'
        AND c.type = 'task'
        AND c.task_id = ${taskId}::uuid
        AND (a.transcript_text IS NOT NULL OR COALESCE(a.transcript_status, 'none') <> 'none')
    `);
  }

  /** Сбрасывает расшифровки голосовых сообщений во всех беседах указанного проекта (ADR-0050, #1711). */
  async clearVoiceTranscriptsByProjectId(
    projectId: string,
    tx?: TransactionClient,
  ): Promise<number> {
    return (tx ?? this.prisma).$executeRaw(Prisma.sql`
      UPDATE message_attachments a
      SET transcript_status = 'none', transcript_text = NULL
      FROM messages m
      JOIN conversations c ON c.id = m.conversation_id
      WHERE a.message_id = m.id
        AND a.kind = 'voice'
        AND c.project_id = ${projectId}::uuid
        AND (a.transcript_text IS NOT NULL OR COALESCE(a.transcript_status, 'none') <> 'none')
    `);
  }
}
