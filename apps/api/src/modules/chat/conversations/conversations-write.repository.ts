import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { ConversationPermissions, EntityMentionKind } from '@nodus/contracts';
import { mergePermissions } from '../permissions.js';

/** Снимок данных беседы перед полным удалением владельцем или администратором (#1688, #1876). */
export interface ConversationDeletionSnapshot {
  id: string;
  type: string;
  title: string | null;
  projectId: string | null;
  systemKey: string | null;
  userMin: string | null;
  userMax: string | null;
  avatarFileId: string | null;
  memberIds: string[];
  fileIds: string[];
  backlinkTargets: Array<{ entityKind: EntityMentionKind; entityId: string }>;
}

/**
 * Запись агрегата Conversation: создание (find-or-create direct с
 * гонкоустойчивостью, группа/канал), атрибуты беседы (название, аватар),
 * лок строки беседы для мутаций состава. Выделено из ConversationsRepository
 * (I5: файл агрегата перерос 500 строк).
 */
@Injectable()
export class ConversationsWriteRepository {
  constructor(private readonly prisma: PrismaService) {}

  private client(tx?: TransactionClient): PrismaService | TransactionClient {
    return tx ?? this.prisma;
  }

  /**
   * Find-or-create direct: нормализованная пара (user_min <= user_max, равны
   * у «Заметок») + частичный уникальный индекс. Гонку закрывает ON CONFLICT:
   * INSERT ждёт конкурента, при его коммите возвращает 0 строк → повторный
   * SELECT. Advisory-локи не нужны (уникальный индекс — арбитр).
   */
  async findOrCreateDirect(
    userId: string,
    peerId: string,
    tx?: TransactionClient,
    allowCreate = true,
  ): Promise<{ id: string; created: boolean } | null> {
    const client = this.client(tx);
    // Нормализуем UUID к каноничному lowercase до сравнения пары (user_min <= user_max),
    // иначе uppercase-символы ('A'-'F' < 'a'-'f' в ASCII) инвертируют порядок пары
    // и падают на CHECK conversations_direct_pair_check (PG 23514) после приведения ::uuid (#1916).
    const normalizedUserId = userId.toLowerCase();
    const normalizedPeerId = peerId.toLowerCase();
    const userMin = normalizedUserId < normalizedPeerId ? normalizedUserId : normalizedPeerId;
    const userMax = normalizedUserId < normalizedPeerId ? normalizedPeerId : normalizedUserId;
    const existing = await client.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT id FROM conversations
      WHERE type = 'direct' AND user_min = ${userMin}::uuid AND user_max = ${userMax}::uuid
      LIMIT 1
    `);
    if (existing[0]) return { id: existing[0].id, created: false };
    if (!allowCreate) return null;

    const permissions = mergePermissions();
    const inserted = await client.$queryRaw<{ id: string }[]>(Prisma.sql`
      INSERT INTO conversations (id, type, permissions, created_by, user_min, user_max, updated_at)
      VALUES (${randomUUID()}::uuid, 'direct', ${JSON.stringify(permissions)}::jsonb,
              ${normalizedUserId}::uuid, ${userMin}::uuid, ${userMax}::uuid, now())
      ON CONFLICT (user_min, user_max) WHERE type = 'direct' DO NOTHING
      RETURNING id
    `);
    if (inserted[0]) {
      await this.addDirectMembers(inserted[0].id, userMin, userMax, normalizedUserId, client);
      return { id: inserted[0].id, created: true };
    }
    // Конкурент выиграл-insert: повторный SELECT видит его коммит (READ COMMITTED).
    const raced = await client.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT id FROM conversations
      WHERE type = 'direct' AND user_min = ${userMin}::uuid AND user_max = ${userMax}::uuid
      LIMIT 1
    `);
    if (!raced[0]) {
      // Обе ветки пусты: конкурент откатился между INSERT и SELECT — повторяем вставку.
      const retry = await client.$queryRaw<{ id: string }[]>(Prisma.sql`
        INSERT INTO conversations (id, type, permissions, created_by, user_min, user_max, updated_at)
        VALUES (${randomUUID()}::uuid, 'direct', ${JSON.stringify(permissions)}::jsonb,
                ${normalizedUserId}::uuid, ${userMin}::uuid, ${userMax}::uuid, now())
        ON CONFLICT (user_min, user_max) WHERE type = 'direct' DO NOTHING
        RETURNING id
      `);
      if (!retry[0]) throw new Error('find-or-create direct: unexpected double race');
      await this.addDirectMembers(retry[0].id, userMin, userMax, normalizedUserId, client);
      return { id: retry[0].id, created: true };
    }
    return { id: raced[0].id, created: false };
  }

  private async addDirectMembers(
    conversationId: string,
    userMin: string,
    userMax: string,
    creatorId: string,
    client: PrismaService | TransactionClient,
  ): Promise<void> {
    const role = 'member';
    // Собеседник не видит пустую личку, пока в ней нет сообщений (#343):
    // просмотр карточки сотрудника создаёт беседу, но не сообщает ему об
    // этом. Первая активность раскрывает скрытую у всех (модель «Скрыть»,
    // #103) — беседа появится у него вместе с сообщением.
    await client.$executeRaw(Prisma.sql`
      INSERT INTO conversation_members (conversation_id, user_id, role, hidden, updated_at)
      VALUES (${conversationId}::uuid, ${userMin}::uuid, ${role}, ${userMin !== creatorId}, now()),
             (${conversationId}::uuid, ${userMax}::uuid, ${role}, ${userMax !== creatorId}, now())
      ON CONFLICT DO NOTHING
    `);
  }

  /** Создание группы/канала: создатель — owner, участники — member. */
  async createGroup(
    input: {
      type: 'group' | 'project_channel';
      title: string;
      description: string | null;
      visibility: string | null;
      permissions: ConversationPermissions;
      createdBy: string;
      memberIds: string[];
    },
    tx?: TransactionClient,
  ): Promise<string> {
    const client = this.client(tx);
    const id = randomUUID();
    await client.conversation.create({
      data: {
        id,
        type: input.type,
        title: input.title,
        description: input.description,
        visibility: input.visibility,
        permissions: input.permissions as Prisma.InputJsonValue,
        createdBy: input.createdBy,
        members: {
          create: [
            { userId: input.createdBy, role: 'owner' },
            ...input.memberIds.map((userId) => ({ userId, role: 'member' })),
          ],
        },
      },
      select: { id: true },
    });
    return id;
  }

  /** Блокировка строки беседы (только внутри tx): сериализует конкурирующие
   *  мутации состава — перечёт лимита под локом точен (TOCTOU add, #195). */
  async lockConversation(conversationId: string, tx: TransactionClient): Promise<void> {
    await tx.$queryRaw(Prisma.sql`
      SELECT id FROM conversations WHERE id = ${conversationId}::uuid FOR UPDATE
    `);
  }

  /** Переименование (право changeInfo, #186); 0 строк — беседы нет. */
  async updateTitle(
    conversationId: string,
    title: string,
    tx?: TransactionClient,
  ): Promise<boolean> {
    const client = this.client(tx);
    const count = await client.$executeRaw(Prisma.sql`
      UPDATE conversations SET title = ${title}, updated_at = now()
      WHERE id = ${conversationId}::uuid
    `);
    return count > 0;
  }

  /** Текущий `avatar_file_id` беседы для отправки в корзину при смене/удалении (#1238 F2). */
  async findAvatarFileId(conversationId: string): Promise<string | null> {
    const rows = await this.prisma.$queryRaw<Array<{ avatarFileId: string | null }>>(Prisma.sql`
      SELECT avatar_file_id AS "avatarFileId" FROM conversations
      WHERE id = ${conversationId}::uuid
      LIMIT 1
    `);
    return rows[0]?.avatarFileId ?? null;
  }

  /** Аватар беседы: fileId деривата или null («убрать», #186). */
  async updateAvatar(
    conversationId: string,
    fileId: string | null,
    tx?: TransactionClient,
  ): Promise<boolean> {
    const client = this.client(tx);
    const count = await client.$executeRaw(Prisma.sql`
      UPDATE conversations SET avatar_file_id = ${fileId}::uuid, updated_at = now()
      WHERE id = ${conversationId}::uuid
    `);
    return count > 0;
  }

  /** Удаляет пустую свежесозданную группу без сообщений (откат при проигрыше гонки find-or-create). */
  async deleteEmptyGroup(conversationId: string, tx?: TransactionClient): Promise<void> {
    const client = this.client(tx);
    await client.$executeRaw(Prisma.sql`
      DELETE FROM conversations
      WHERE id = ${conversationId}::uuid
        AND type = 'group'
        AND last_message_at IS NULL
    `);
  }

  /**
   * Собирает метаданные, список участников, ссылки на файлы (аватар + корневые
   * вложения; превью `thumb_file_id` уходят каскадом по `derived_from`, чтобы не
   * задеть пересланные копии в других чатах) и цели обратных ссылок (с лимитом)
   * ДО каскадного удаления беседы владельцем или администратором (#1688, #1876).
   */
  async collectDeletionSnapshot(
    conversationId: string,
    tx: TransactionClient,
  ): Promise<ConversationDeletionSnapshot | null> {
    const convRows = await tx.$queryRaw<
      Array<{
        id: string;
        type: string;
        title: string | null;
        projectId: string | null;
        systemKey: string | null;
        userMin: string | null;
        userMax: string | null;
        avatarFileId: string | null;
      }>
    >(Prisma.sql`
      SELECT id, type, title,
             project_id AS "projectId",
             system_key AS "systemKey",
             user_min AS "userMin",
             user_max AS "userMax",
             avatar_file_id AS "avatarFileId"
      FROM conversations
      WHERE id = ${conversationId}::uuid
      LIMIT 1
    `);
    const conv = convRows[0];
    if (!conv) return null;

    const memberRows = await tx.$queryRaw<Array<{ userId: string }>>(Prisma.sql`
      SELECT user_id AS "userId"
      FROM conversation_members
      WHERE conversation_id = ${conversationId}::uuid
    `);
    const attachmentRows = await tx.$queryRaw<Array<{ fileId: string }>>(Prisma.sql`
      SELECT DISTINCT ma.file_id AS "fileId"
      FROM message_attachments ma
      INNER JOIN messages m ON m.id = ma.message_id
      WHERE m.conversation_id = ${conversationId}::uuid
    `);
    const backlinkRows = await tx.$queryRaw<
      Array<{ entityKind: EntityMentionKind; entityId: string }>
    >(Prisma.sql`
      SELECT DISTINCT mem.entity_kind AS "entityKind", mem.entity_id AS "entityId"
      FROM message_entity_mentions mem
      INNER JOIN messages m ON m.id = mem.message_id
      WHERE m.conversation_id = ${conversationId}::uuid
      ORDER BY mem.entity_kind, mem.entity_id
      LIMIT 500
    `);

    const fileIds = [...new Set(attachmentRows.map((row) => row.fileId))];

    return {
      id: conv.id,
      type: conv.type,
      title: conv.title,
      projectId: conv.projectId,
      systemKey: conv.systemKey,
      userMin: conv.userMin,
      userMax: conv.userMax,
      avatarFileId: conv.avatarFileId,
      memberIds: memberRows.map((row) => row.userId),
      fileIds,
      backlinkTargets: backlinkRows,
    };
  }

  /**
   * Полностью удаляет беседу в БД (#1688): перед `DELETE FROM conversations`
   * сбрасывает самоссылки `messages.reply_to_id` и `thread_root_id`, так как
   * на них стоит `ON DELETE RESTRICT` и прямой каскад упадёт с ошибкой FK `23503`.
   */
  async deleteConversationCascade(conversationId: string, tx: TransactionClient): Promise<boolean> {
    await tx.$executeRaw(Prisma.sql`
      UPDATE messages
      SET reply_to_id = NULL, thread_root_id = NULL
      WHERE conversation_id = ${conversationId}::uuid
        AND (reply_to_id IS NOT NULL OR thread_root_id IS NOT NULL)
    `);
    const count = await tx.$executeRaw(Prisma.sql`
      DELETE FROM conversations
      WHERE id = ${conversationId}::uuid
    `);
    return count > 0;
  }
}
