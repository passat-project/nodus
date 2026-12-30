import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';

import { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { mergePermissions } from '../permissions.js';

/**
 * Беседа письма (#55, Р10): find-or-create по `letter_id` (частичный unique
 * `WHERE type='letter'` — арбитр гонки обработчика и GET by-letter) и
 * синхронизация состава с адресатом и участниками. Таблицы чата — только
 * здесь (I3/I6); строки `letters` читает порт `LETTER_CHAT_READER`.
 */
@Injectable()
export class LetterChatRepository {
  async findOrCreate(
    tx: TransactionClient,
    letterId: string,
    createdBy: string,
    projectId: string | null = null,
    entityClosed = false,
  ): Promise<{ id: string; created: boolean }> {
    const existing = await this.find(tx, letterId);
    if (existing) return { id: existing, created: false };
    const inserted = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
      INSERT INTO conversations (id, type, letter_id, project_id, entity_closed, permissions, created_by, updated_at)
      VALUES (${randomUUID()}::uuid, 'letter', ${letterId}::uuid, ${projectId}::uuid, ${entityClosed},
              ${JSON.stringify(mergePermissions())}::jsonb, ${createdBy}::uuid, now())
      ON CONFLICT (letter_id) WHERE type = 'letter' AND letter_id IS NOT NULL DO NOTHING
      RETURNING id
    `);
    if (inserted[0]) return { id: inserted[0].id, created: true };
    const raced = await this.find(tx, letterId);
    if (!raced) throw new Error('letter chat: find-or-create race lost twice');
    return { id: raced, created: false };
  }

  /** Обновляет `project_id` и `entity_closed` беседы письма (#456, #1510).
   *  Блокирует строку беседы `FOR UPDATE` и возвращает факт изменения и прежний `project_id`. */
  async syncEntityState(
    tx: TransactionClient,
    conversationId: string,
    projectId: string | null,
    entityClosed: boolean,
  ): Promise<{ changed: boolean; previousProjectId: string | null }> {
    const before = await tx.$queryRaw<{ project_id: string | null }[]>(Prisma.sql`
      SELECT project_id FROM conversations WHERE id = ${conversationId}::uuid FOR UPDATE
    `);
    const previousProjectId = before[0]?.project_id ?? null;
    const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
      UPDATE conversations
      SET project_id = ${projectId}::uuid, entity_closed = ${entityClosed}, updated_at = now()
      WHERE id = ${conversationId}::uuid
        AND (project_id IS DISTINCT FROM ${projectId}::uuid OR entity_closed IS DISTINCT FROM ${entityClosed})
      RETURNING id
    `);
    return { changed: rows.length > 0, previousProjectId };
  }

  /** Снимает `muted = false` при явном присоединении к обсуждению письма (`POST /join`, #456). */
  async unmuteMember(tx: TransactionClient, conversationId: string, userId: string): Promise<void> {
    await tx.$executeRaw(Prisma.sql`
      UPDATE conversation_members SET muted = false, updated_at = now()
      WHERE conversation_id = ${conversationId}::uuid AND user_id = ${userId}::uuid
    `);
  }

  async find(tx: TransactionClient, letterId: string): Promise<string | null> {
    const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT id FROM conversations WHERE type = 'letter' AND letter_id = ${letterId}::uuid LIMIT 1
    `);
    return rows[0]?.id ?? null;
  }

  async members(tx: TransactionClient, conversationId: string): Promise<string[]> {
    const rows = await tx.$queryRaw<{ user_id: string }[]>(Prisma.sql`
      SELECT user_id FROM conversation_members WHERE conversation_id = ${conversationId}::uuid
    `);
    return rows.map((row) => row.user_id);
  }

  async addMembers(
    tx: TransactionClient,
    conversationId: string,
    members: { userId: string; role: string; muted: boolean }[],
  ): Promise<string[]> {
    if (members.length === 0) return [];
    const values = Prisma.join(
      members.map(
        (member) =>
          Prisma.sql`(${conversationId}::uuid, ${member.userId}::uuid, ${member.role}, ${member.muted}, now())`,
      ),
      ',',
    );
    const rows = await tx.$queryRaw<{ user_id: string }[]>(Prisma.sql`
      INSERT INTO conversation_members (conversation_id, user_id, role, muted, updated_at)
      VALUES ${values}
      ON CONFLICT (conversation_id, user_id) DO NOTHING
      RETURNING user_id
    `);
    return rows.map((row) => row.user_id);
  }

  async removeMembers(tx: TransactionClient, conversationId: string, userIds: string[]) {
    if (userIds.length === 0) return;
    await tx.$executeRaw(Prisma.sql`
      DELETE FROM conversation_members
      WHERE conversation_id = ${conversationId}::uuid AND user_id = ANY(${userIds}::uuid[])
    `);
    await tx.$executeRaw(Prisma.sql`
      DELETE FROM conversation_drafts
      WHERE conversation_id = ${conversationId}::uuid AND user_id = ANY(${userIds}::uuid[])
    `);
    // Порядок чистки совпадает с `readConversation` (`conversation_members` →
    // `thread_participants` → `thread_reads`), исключая ABBA-deadlock (#1516).
    await tx.$executeRaw(Prisma.sql`
      DELETE FROM thread_participants
      WHERE user_id = ANY(${userIds}::uuid[])
        AND thread_root_id IN (
          SELECT id FROM messages WHERE conversation_id = ${conversationId}::uuid
        )
    `);
    await tx.$executeRaw(Prisma.sql`
      DELETE FROM thread_reads
      WHERE user_id = ANY(${userIds}::uuid[])
        AND thread_root_id IN (
          SELECT id FROM messages WHERE conversation_id = ${conversationId}::uuid
        )
    `);
    await tx.$executeRaw(Prisma.sql`
      DELETE FROM unread_message_reactions
      WHERE conversation_id = ${conversationId}::uuid
        AND recipient_id = ANY(${userIds}::uuid[])
    `);
  }

  async lock(tx: TransactionClient, conversationId: string): Promise<void> {
    await tx.$queryRaw(Prisma.sql`
      SELECT id FROM conversations WHERE id = ${conversationId}::uuid FOR UPDATE
    `);
  }

  /** Письма, в беседах которых состоят указанные сотрудники (SEC-18: отзыв `correspondence.register`). */
  async letterIdsForUsers(tx: TransactionClient, userIds: readonly string[]): Promise<string[]> {
    if (userIds.length === 0) return [];
    const rows = await tx.$queryRaw<{ letter_id: string }[]>(Prisma.sql`
      SELECT DISTINCT c.letter_id
      FROM conversations c
      JOIN conversation_members cm ON cm.conversation_id = c.id
      WHERE c.type = 'letter'
        AND c.letter_id IS NOT NULL
        AND cm.user_id = ANY(${userIds}::uuid[])
    `);
    return rows.map((row) => row.letter_id);
  }

  /** Возвращает уникальные `fileId` вложений сообщений беседы письма (для очистки кэша OCR при ADR-0050). */
  async attachmentFileIds(tx: TransactionClient, conversationId: string): Promise<string[]> {
    const rows = await tx.$queryRaw<{ file_id: string }[]>(Prisma.sql`
      SELECT DISTINCT a.file_id
      FROM message_attachments a
      JOIN messages m ON m.id = a.message_id
      WHERE m.conversation_id = ${conversationId}::uuid
        AND a.message_id IS NOT NULL
    `);
    return rows.map((row) => row.file_id);
  }
}
