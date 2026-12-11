import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { mergePermissions } from '../permissions.js';

/**
 * Репозиторий ленивых бесед папок проекта (`type='project_node'`, #456):
 * поиск по `node_id`, атомарный `findOrCreate` под частичным unique-индексом
 * `conversations_project_node_unique_key` и идемпотентное добавление участников.
 */
@Injectable()
export class ProjectNodeChatRepository {
  constructor(private readonly prisma: PrismaService) {}

  private client(tx?: TransactionClient): PrismaService | TransactionClient {
    return tx ?? this.prisma;
  }

  /** Ищет существующую беседу `project_node` по идентификатору папки. */
  async findByNode(nodeId: string, tx?: TransactionClient): Promise<string | null> {
    const rows = await this.client(tx).$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM conversations
      WHERE type = 'project_node' AND node_id = ${nodeId}::uuid
      LIMIT 1
    `);
    return rows[0]?.id ?? null;
  }

  /** Атомарно создаёт или находит беседу `project_node` для папки структуры. */
  async findOrCreate(
    tx: TransactionClient,
    params: { projectId: string; nodeId: string; createdBy: string; entityClosed: boolean },
  ): Promise<{ id: string; created: boolean }> {
    const existing = await this.findByNode(params.nodeId, tx);
    if (existing) return { id: existing, created: false };
    const perms = JSON.stringify(mergePermissions());
    const inserted = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      INSERT INTO conversations (
        id, type, project_id, node_id, title, visibility, permissions, entity_closed, created_by, updated_at
      )
      VALUES (
        ${randomUUID()}::uuid, 'project_node', ${params.projectId}::uuid, ${params.nodeId}::uuid,
        NULL, 'closed', ${perms}::jsonb, ${params.entityClosed}, ${params.createdBy}::uuid, now()
      )
      ON CONFLICT (node_id) WHERE type = 'project_node' AND node_id IS NOT NULL DO NOTHING
      RETURNING id
    `);
    if (inserted[0]) return { id: inserted[0].id, created: true };
    const raced = await this.findByNode(params.nodeId, tx);
    if (!raced) throw new Error('project_node: find-or-create race lost twice');
    return { id: raced, created: false };
  }

  /** Идемпотентно добавляет участников проекта в беседу папки (`following` по умолчанию `false`). */
  async addMembers(
    tx: TransactionClient,
    conversationId: string,
    members: readonly { userId: string; role: string }[],
    following = false,
  ): Promise<string[]> {
    if (members.length === 0) return [];
    const values = Prisma.join(
      members.map(
        (m) =>
          Prisma.sql`(${conversationId}::uuid, ${m.userId}::uuid, ${m.role}, false, ${following}, now())`,
      ),
      ',',
    );
    const rows = await tx.$queryRaw<Array<{ user_id: string }>>(Prisma.sql`
      INSERT INTO conversation_members (conversation_id, user_id, role, muted, following, updated_at)
      VALUES ${values}
      ON CONFLICT (conversation_id, user_id) DO NOTHING
      RETURNING user_id
    `);
    return rows.map((r) => r.user_id);
  }
}
