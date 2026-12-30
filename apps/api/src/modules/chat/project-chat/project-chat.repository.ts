import { randomUUID } from 'node:crypto';
import { Injectable, Optional } from '@nestjs/common';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { mergePermissions } from '../permissions.js';

export type ManagedProjectConversationType = 'project_channel' | 'project_chat';

/**
 * Беседы проекта (#52, #456): `project_channel`, `project_chat` и `project_node`
 * с привязкой `project_id` (частичные unique-индексы защищают гонки) и
 * составом-проекцией участников проекта. Таблицы чата — только здесь (I3/I6).
 */
@Injectable()
export class ProjectChatRepository {
  constructor(@Optional() private readonly prisma?: PrismaService) {}

  /**
   * Read-only проверка (#1431): если `project_channel` и `project_chat` уже созданы
   * и пользователь состоит в обеих беседах, отдаёт их id без транзакции и `FOR UPDATE`.
   */
  async findSyncedForUser(
    projectId: string,
    userId: string,
  ): Promise<{ channelId: string; chatId: string } | null> {
    if (!this.prisma) return null;
    const rows = await this.prisma.$queryRaw<{ id: string; type: string }[]>(Prisma.sql`
      SELECT c.id, c.type
      FROM conversations c
      JOIN conversation_members cm
        ON cm.conversation_id = c.id AND cm.user_id = ${userId}::uuid
      WHERE c.project_id = ${projectId}::uuid
        AND c.type IN ('project_channel', 'project_chat')
    `);
    const channelId = rows.find((r) => r.type === 'project_channel')?.id;
    const chatId = rows.find((r) => r.type === 'project_chat')?.id;
    if (!channelId || !chatId) return null;
    return { channelId, chatId };
  }

  async findOrCreate(
    tx: TransactionClient,
    projectId: string,
    title: string,
    createdBy: string,
    type: ManagedProjectConversationType = 'project_channel',
    entityClosed = false,
  ): Promise<{ id: string; created: boolean }> {
    const existing = await this.find(tx, projectId, type);
    if (existing) return { id: existing, created: false };
    const perms = JSON.stringify(mergePermissions());
    const inserted =
      type === 'project_channel'
        ? await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
            INSERT INTO conversations (id, type, project_id, title, visibility, permissions, entity_closed, created_by, updated_at)
            VALUES (${randomUUID()}::uuid, 'project_channel', ${projectId}::uuid, ${title}, 'closed',
                    ${perms}::jsonb, ${entityClosed}, ${createdBy}::uuid, now())
            ON CONFLICT (project_id) WHERE type = 'project_channel' AND project_id IS NOT NULL DO NOTHING
            RETURNING id
          `)
        : await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
            INSERT INTO conversations (id, type, project_id, title, visibility, permissions, entity_closed, created_by, updated_at)
            VALUES (${randomUUID()}::uuid, 'project_chat', ${projectId}::uuid, ${title}, 'closed',
                    ${perms}::jsonb, ${entityClosed}, ${createdBy}::uuid, now())
            ON CONFLICT (project_id) WHERE type = 'project_chat' AND project_id IS NOT NULL DO NOTHING
            RETURNING id
          `);
    if (inserted[0]) return { id: inserted[0].id, created: true };
    const raced = await this.find(tx, projectId, type);
    if (!raced) throw new Error(`${type}: find-or-create race lost twice`);
    return { id: raced, created: false };
  }

  async find(
    tx: TransactionClient,
    projectId: string,
    type: ManagedProjectConversationType = 'project_channel',
  ): Promise<string | null> {
    const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT id FROM conversations
      WHERE type = ${type} AND project_id = ${projectId}::uuid LIMIT 1
    `);
    return rows[0]?.id ?? null;
  }

  /** Все беседы папок `project_node` проекта в детерминированном порядке `id ASC` (защита от ABBA). */
  async listNodeConversationIds(tx: TransactionClient, projectId: string): Promise<string[]> {
    const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT id FROM conversations
      WHERE type = 'project_node' AND project_id = ${projectId}::uuid
      ORDER BY id ASC
    `);
    return rows.map((r) => r.id);
  }

  /** Обновляет `entity_closed` у всех бесед проекта (`project_channel`/`project_chat`/`project_node`). */
  async setProjectClosed(
    tx: TransactionClient,
    projectId: string,
    closed: boolean,
  ): Promise<string[]> {
    const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
      UPDATE conversations
      SET entity_closed = ${closed}, updated_at = now()
      WHERE project_id = ${projectId}::uuid
        AND type IN ('project_channel', 'project_chat', 'project_node')
        AND entity_closed IS DISTINCT FROM ${closed}
      RETURNING id
    `);
    return rows.map((r) => r.id);
  }

  /** Событие `project.node_deleted`: закрывает пустую беседу удалённой папки и отвязывает `node_id` (I3). */
  async closeDeletedNode(tx: TransactionClient, nodeId: string): Promise<string | null> {
    const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
      UPDATE conversations
      SET entity_closed = true, node_id = NULL, updated_at = now()
      WHERE type = 'project_node' AND node_id = ${nodeId}::uuid
      RETURNING id
    `);
    return rows[0]?.id ?? null;
  }

  /** Переименование проекта → заголовок канала/чата (Р8, #456). */
  async rename(tx: TransactionClient, conversationId: string, title: string): Promise<void> {
    await tx.$executeRaw(Prisma.sql`
      UPDATE conversations SET title = ${title}, updated_at = now()
      WHERE id = ${conversationId}::uuid
    `);
  }

  async members(tx: TransactionClient, conversationId: string): Promise<string[]> {
    const rows = await tx.$queryRaw<{ user_id: string }[]>(Prisma.sql`
      SELECT user_id FROM conversation_members WHERE conversation_id = ${conversationId}::uuid
    `);
    return rows.map((r) => r.user_id);
  }

  /** Роли текущих участников (owner/member) — для даунгрейда при transfer. */
  async roles(
    tx: TransactionClient,
    conversationId: string,
  ): Promise<{ userId: string; role: string }[]> {
    const rows = await tx.$queryRaw<{ user_id: string; role: string }[]>(Prisma.sql`
      SELECT user_id, role FROM conversation_members WHERE conversation_id = ${conversationId}::uuid
    `);
    return rows.map((row) => ({ userId: row.user_id, role: row.role }));
  }

  async updateRoles(
    tx: TransactionClient,
    conversationId: string,
    entries: { userId: string; role: string }[],
  ): Promise<void> {
    for (const entry of entries) {
      await tx.$executeRaw(Prisma.sql`
        UPDATE conversation_members SET role = ${entry.role}, updated_at = now()
        WHERE conversation_id = ${conversationId}::uuid AND user_id = ${entry.userId}::uuid
      `);
    }
  }

  async addMembers(
    tx: TransactionClient,
    conversationId: string,
    members: { userId: string; role: string }[],
    following = true,
  ): Promise<string[]> {
    if (members.length === 0) return [];
    const values = Prisma.join(
      members.map(
        (m) =>
          Prisma.sql`(${conversationId}::uuid, ${m.userId}::uuid, ${m.role}, false, ${following}, now())`,
      ),
      ',',
    );
    const rows = await tx.$queryRaw<{ user_id: string }[]>(Prisma.sql`
      INSERT INTO conversation_members (conversation_id, user_id, role, muted, following, updated_at)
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
}
