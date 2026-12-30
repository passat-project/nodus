import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';

import { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { mergePermissions } from '../permissions.js';

/**
 * Беседа задачи (#252): find-or-create по task_id (частичный unique —
 * арбитр гонки обработчика события и GET by-task) и синхронизация состава
 * с участниками задачи. Таблицы чата — только здесь (I3/I6).
 */
@Injectable()
export class TaskChatRepository {
  async findOrCreate(
    tx: TransactionClient,
    taskId: string,
    createdBy: string,
    projectId: string | null = null,
    entityClosed = false,
  ): Promise<{ id: string; created: boolean }> {
    const existing = await this.find(tx, taskId);
    if (existing) return { id: existing, created: false };
    // Состав ведёт задача: ручное добавление/исключение недоступно по типу
    // беседы (#195), матрица — дефолтная (пишут все участники).
    const inserted = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
      INSERT INTO conversations (id, type, task_id, project_id, entity_closed, permissions, created_by, updated_at)
      VALUES (${randomUUID()}::uuid, 'task', ${taskId}::uuid, ${projectId}::uuid, ${entityClosed},
              ${JSON.stringify(mergePermissions())}::jsonb, ${createdBy}::uuid, now())
      ON CONFLICT (task_id) WHERE type = 'task' AND task_id IS NOT NULL DO NOTHING
      RETURNING id
    `);
    if (inserted[0]) return { id: inserted[0].id, created: true };
    const raced = await this.find(tx, taskId);
    if (!raced) throw new Error('task chat: find-or-create race lost twice');
    return { id: raced, created: false };
  }

  /** Обновляет `project_id` и `entity_closed` беседы задачи (перенос/закрытие, #456, #1510).
   *  Возвращает факт изменения и прежний `project_id` для адресного обновления списков проектов. */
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

  /** Снимает `muted = false` при явном присоединении к обсуждению (`POST /join`, #456). */
  async unmuteMember(tx: TransactionClient, conversationId: string, userId: string): Promise<void> {
    await tx.$executeRaw(Prisma.sql`
      UPDATE conversation_members SET muted = false, updated_at = now()
      WHERE conversation_id = ${conversationId}::uuid AND user_id = ${userId}::uuid
    `);
  }

  async find(tx: TransactionClient, taskId: string): Promise<string | null> {
    const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT id FROM conversations WHERE type = 'task' AND task_id = ${taskId}::uuid LIMIT 1
    `);
    return rows[0]?.id ?? null;
  }

  async members(tx: TransactionClient, conversationId: string): Promise<string[]> {
    const rows = await tx.$queryRaw<{ user_id: string }[]>(Prisma.sql`
      SELECT user_id FROM conversation_members WHERE conversation_id = ${conversationId}::uuid
    `);
    return rows.map((r) => r.user_id);
  }

  async addMembers(
    tx: TransactionClient,
    conversationId: string,
    members: { userId: string; role: string; muted: boolean }[],
  ): Promise<string[]> {
    if (members.length === 0) return [];
    const values = Prisma.join(
      members.map(
        (m) =>
          Prisma.sql`(${conversationId}::uuid, ${m.userId}::uuid, ${m.role}, ${m.muted}, now())`,
      ),
      ',',
    );
    const rows = await tx.$queryRaw<{ user_id: string }[]>(Prisma.sql`
      INSERT INTO conversation_members (conversation_id, user_id, role, muted, updated_at)
      VALUES ${values}
      ON CONFLICT (conversation_id, user_id) DO NOTHING
      RETURNING user_id
    `);
    return rows.map((r) => r.user_id);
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

  /** Возвращает уникальные `fileId` вложений сообщений беседы задачи (очистка кэша OCR при ADR-0050, #1264). */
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

  /** Возвращает уникальные `taskId` бесед задач проекта (опционально сужая до бесед с участниками `memberUserIds`, #1709). */
  async findTaskIdsByProject(
    projectId: string,
    tx?: TransactionClient,
    memberUserIds?: readonly string[],
  ): Promise<string[]> {
    if (!tx) return [];
    const uniqueMembers = memberUserIds ? [...new Set(memberUserIds)] : [];
    const memberClause =
      uniqueMembers.length > 0
        ? Prisma.sql`AND EXISTS (
            SELECT 1 FROM conversation_members cm
            WHERE cm.conversation_id = c.id AND cm.user_id = ANY(${uniqueMembers}::uuid[])
          )`
        : Prisma.empty;
    const rows = await tx.$queryRaw<{ task_id: string }[]>(Prisma.sql`
      SELECT DISTINCT c.task_id
      FROM conversations c
      WHERE c.type = 'task'
        AND c.project_id = ${projectId}::uuid
        AND c.task_id IS NOT NULL
        ${memberClause}
    `);
    return rows.map((row) => row.task_id);
  }
}
