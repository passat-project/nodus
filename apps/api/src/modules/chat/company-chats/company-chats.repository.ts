import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ui, type CompanySystemChatKey, type ConversationPermissions } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/** Запись системного корпоративного чата, найденная или созданная в транзакции. */
export interface CompanySystemConversation {
  id: string;
  systemKey: CompanySystemChatKey;
  type: 'group' | 'project_channel';
  title: string;
  createdBy: string;
  created: boolean;
}

interface CompanyChatSpec {
  systemKey: CompanySystemChatKey;
  type: 'group' | 'project_channel';
  title: string;
  description: string;
  permissions: ConversationPermissions;
}

/** Описание обоих системных корпоративных чатов (#1590): «Общий чат» и «Новости компании». */
const COMPANY_CHAT_SPECS: readonly CompanyChatSpec[] = [
  {
    systemKey: 'company_news',
    type: 'project_channel',
    title: ui.chat.companyNewsTitle,
    description: 'Официальные новости и объявления; обсуждение — в тредах постов.',
    permissions: {
      changeInfo: 'admin',
      addMembers: 'admin',
      removeMembers: 'admin',
      post: 'admin',
      manageSettings: 'owner',
    },
  },
  {
    systemKey: 'company_general',
    type: 'group',
    title: ui.chat.companyGeneralTitle,
    description: 'Общий рабочий чат сотрудников компании.',
    permissions: {
      changeInfo: 'admin',
      addMembers: 'admin',
      removeMembers: 'admin',
      post: 'member',
      manageSettings: 'owner',
    },
  },
];

/**
 * Репозиторий системных корпоративных чатов (#1590):
 * - создание и поиск `company_general` («Общий чат») и `company_news` («Новости компании»);
 * - привязка предсуществующего канала «Новости компании» на проде без создания дубля;
 * - дозачисление участников с `last_read_seq = c.last_seq` и удаление выбывших сотрудников
 *   без лимита 200 участников.
 */
@Injectable()
export class CompanyChatsRepository {
  /** Находит существующие системные корпоративные чаты в детерминированном порядке `id ASC`. */
  async findExisting(tx: TransactionClient): Promise<CompanySystemConversation[]> {
    const rows = await tx.$queryRaw<
      {
        id: string;
        system_key: CompanySystemChatKey;
        type: 'group' | 'project_channel';
        title: string | null;
        created_by: string;
      }[]
    >(Prisma.sql`
      SELECT id, system_key, type, title, created_by
      FROM conversations
      WHERE system_key IN ('company_general', 'company_news')
      ORDER BY id ASC
    `);
    return rows.map((row) => ({
      id: row.id,
      systemKey: row.system_key,
      type: row.type,
      title: row.title ?? '',
      createdBy: row.created_by,
      created: false,
    }));
  }

  /**
   * Находит оба системных корпоративных чата или создаёт недостающие
   * (с учётом привязки уже существующего канала «Новости компании»).
   * Возвращает список в порядке `id ASC` для безопасной блокировки `FOR UPDATE`.
   */
  async findOrCreateAll(
    tx: TransactionClient,
    creatorId: string,
  ): Promise<CompanySystemConversation[]> {
    const results: CompanySystemConversation[] = [];
    for (const spec of COMPANY_CHAT_SPECS) {
      results.push(await this.findOrCreateOne(tx, spec, creatorId));
    }
    return results.sort((a, b) => a.id.localeCompare(b.id));
  }

  /** Блокирует беседы `FOR UPDATE` в уже отсортированном порядке `id ASC` (защита от ABBA). */
  async lockAll(tx: TransactionClient, conversationIds: readonly string[]): Promise<void> {
    if (conversationIds.length === 0) return;
    await tx.$queryRaw(Prisma.sql`
      SELECT id
      FROM conversations
      WHERE id = ANY(${[...conversationIds]}::uuid[])
      ORDER BY id ASC
      FOR UPDATE
    `);
  }

  /** Проверяет, назначен ли уже владелец в беседе. */
  async hasOwner(tx: TransactionClient, conversationId: string): Promise<boolean> {
    const rows = await tx.$queryRaw<{ exists: boolean }[]>(Prisma.sql`
      SELECT EXISTS (
        SELECT 1
        FROM conversation_members
        WHERE conversation_id = ${conversationId}::uuid
          AND role = 'owner'
      ) AS exists
    `);
    return rows[0]?.exists === true;
  }

  /**
   * Добавляет недостающих участников на «голову» истории (`last_read_seq = c.last_seq`),
   * чтобы новому сотруднику не свалились старые сообщения как непрочитанные.
   * Возвращает список реально добавленных `userId`.
   */
  async addMissingMembersAtHead(
    tx: TransactionClient,
    conversationId: string,
    members: readonly { userId: string; role: 'owner' | 'member' }[],
    following = true,
  ): Promise<string[]> {
    if (members.length === 0) return [];
    const values = Prisma.join(
      members.map((m) => Prisma.sql`(${m.userId}::uuid, ${m.role}::text)`),
      ',',
    );
    const rows = await tx.$queryRaw<{ user_id: string }[]>(Prisma.sql`
      INSERT INTO conversation_members (
        conversation_id,
        user_id,
        role,
        muted,
        following,
        last_read_seq,
        last_feed_read_seq,
        last_read_at,
        last_feed_read_at,
        updated_at
      )
      SELECT
        c.id,
        v.user_id,
        v.role,
        false,
        ${following},
        c.last_seq,
        c.last_seq,
        now(),
        now(),
        now()
      FROM conversations c
      JOIN (VALUES ${values}) AS v(user_id, role) ON TRUE
      WHERE c.id = ${conversationId}::uuid
      ON CONFLICT (conversation_id, user_id) DO NOTHING
      RETURNING user_id
    `);
    return rows.map((row) => row.user_id);
  }

  /**
   * Удаляет выбывшего сотрудника из системной беседы (и чистит черновики/треды
   * в том же порядке, что `readConversation`, чтобы избежать ABBA-дедлоков #1516).
   * Возвращает `true`, если пользователь действительно состоял в беседе.
   */
  async removeMember(
    tx: TransactionClient,
    conversationId: string,
    userId: string,
  ): Promise<boolean> {
    const removed = await tx.$queryRaw<{ user_id: string }[]>(Prisma.sql`
      DELETE FROM conversation_members
      WHERE conversation_id = ${conversationId}::uuid
        AND user_id = ${userId}::uuid
      RETURNING user_id
    `);
    if (removed.length === 0) return false;

    await tx.$executeRaw(Prisma.sql`
      DELETE FROM conversation_drafts
      WHERE conversation_id = ${conversationId}::uuid
        AND user_id = ${userId}::uuid
    `);
    await tx.$executeRaw(Prisma.sql`
      DELETE FROM thread_participants
      WHERE user_id = ${userId}::uuid
        AND thread_root_id IN (
          SELECT id FROM messages WHERE conversation_id = ${conversationId}::uuid
        )
    `);
    await tx.$executeRaw(Prisma.sql`
      DELETE FROM thread_reads
      WHERE user_id = ${userId}::uuid
        AND thread_root_id IN (
          SELECT id FROM messages WHERE conversation_id = ${conversationId}::uuid
        )
    `);
    return true;
  }

  private async findOrCreateOne(
    tx: TransactionClient,
    spec: CompanyChatSpec,
    creatorId: string,
  ): Promise<CompanySystemConversation> {
    const existing = await this.findBySystemKey(tx, spec.systemKey);
    if (existing) return { ...existing, created: false };

    // На случай если открытый канал «Новости компании» уже существует без system_key (прод-совместимость).
    if (spec.systemKey === 'company_news') {
      const adopted = await this.adoptExistingNewsChannel(tx, spec);
      if (adopted) return { ...adopted, created: false };
    }

    const perms = JSON.stringify(spec.permissions);
    const id = randomUUID();
    const inserted = await tx.$queryRaw<
      {
        id: string;
        system_key: CompanySystemChatKey;
        type: 'group' | 'project_channel';
        title: string | null;
        created_by: string;
      }[]
    >(Prisma.sql`
      INSERT INTO conversations (
        id, type, system_key, title, description, visibility, permissions, created_by, updated_at
      )
      VALUES (
        ${id}::uuid,
        ${spec.type},
        ${spec.systemKey},
        ${spec.title},
        ${spec.description},
        'open',
        ${perms}::jsonb,
        ${creatorId}::uuid,
        now()
      )
      ON CONFLICT (system_key) WHERE system_key IS NOT NULL DO NOTHING
      RETURNING id, system_key, type, title, created_by
    `);

    if (inserted[0]) {
      return {
        id: inserted[0].id,
        systemKey: inserted[0].system_key,
        type: inserted[0].type,
        title: inserted[0].title ?? spec.title,
        createdBy: inserted[0].created_by,
        created: true,
      };
    }

    const raced = await this.findBySystemKey(tx, spec.systemKey);
    if (!raced) {
      throw new Error(`Company system chat race lost twice: ${spec.systemKey}`);
    }
    return { ...raced, created: false };
  }

  private async findBySystemKey(
    tx: TransactionClient,
    systemKey: CompanySystemChatKey,
  ): Promise<Omit<CompanySystemConversation, 'created'> | null> {
    const rows = await tx.$queryRaw<
      {
        id: string;
        system_key: CompanySystemChatKey;
        type: 'group' | 'project_channel';
        title: string | null;
        created_by: string;
      }[]
    >(Prisma.sql`
      SELECT id, system_key, type, title, created_by
      FROM conversations
      WHERE system_key = ${systemKey}
      LIMIT 1
    `);
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      systemKey: row.system_key,
      type: row.type,
      title: row.title ?? '',
      createdBy: row.created_by,
    };
  }

  private async adoptExistingNewsChannel(
    tx: TransactionClient,
    spec: CompanyChatSpec,
  ): Promise<Omit<CompanySystemConversation, 'created'> | null> {
    const perms = JSON.stringify(spec.permissions);
    const rows = await tx.$queryRaw<
      {
        id: string;
        system_key: CompanySystemChatKey;
        type: 'group' | 'project_channel';
        title: string | null;
        created_by: string;
      }[]
    >(Prisma.sql`
      UPDATE conversations
      SET system_key = 'company_news',
          visibility = 'open',
          permissions = ${perms}::jsonb,
          updated_at = now()
      WHERE id = (
        SELECT id
        FROM conversations
        WHERE type = 'project_channel'
          AND project_id IS NULL
          AND system_key IS NULL
          AND visibility = 'open'
          AND lower(trim(COALESCE(title, ''))) = lower(${ui.chat.companyNewsTitle})
        ORDER BY created_at ASC, id ASC
        LIMIT 1
      )
      RETURNING id, system_key, type, title, created_by
    `);
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      systemKey: row.system_key,
      type: row.type,
      title: row.title ?? ui.chat.companyNewsTitle,
      createdBy: row.created_by,
    };
  }
}
