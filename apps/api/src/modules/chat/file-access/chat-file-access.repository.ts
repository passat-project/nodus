import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';

/** Строка участия (подмножество колонок conversation_members). */
interface MembershipRow {
  role: string;
}

/** Сведения о живой беседе с файлом и роли участника (null, если пользователь не состоит, #1711). */
export interface ChatFileConversationRow {
  conversationId: string;
  type: string;
  permissions: unknown;
  projectId: string | null;
  taskId?: string | null;
  entityClosed: boolean;
  role: string | null;
}

/** Сведения о живом проектном канале с файлом для расчёта `canEdit`/`immutable` (#1711). */
export interface ChatFileProjectChannelRow {
  projectId: string;
  entityClosed: boolean;
  isMember: boolean;
}

/**
 * Доступ чата к своим таблицам для проверки прав на файл (#138, #1711): таблицы
 * message_attachments/conversation_members — только здесь и в репозиториях
 * chat (I3/I6). Отдельный репозиторий, а не расширение сообщенческого:
 * @Global-модуль доступа не должен тянуть провайдеров ChatModule.
 */
@Injectable()
export class ChatFileAccessRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Беседы, где файл приложен к живому (не удалённому) сообщению.
   * message_id IS NULL — незаклеймленная загрузка: контекстом не считается.
   */
  async conversationIdsByFileId(fileId: string): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ conversationId: string }[]>(Prisma.sql`
      SELECT DISTINCT m.conversation_id AS "conversationId"
      FROM message_attachments a
      JOIN messages m ON m.id = a.message_id
      WHERE a.file_id = ${fileId}::uuid
        AND a.message_id IS NOT NULL
        AND m.deleted_at IS NULL
        AND NOT m.obliterated
    `);
    return rows.map((row) => row.conversationId);
  }

  /**
   * Все живые беседы с указанным файлом вместе с ролью пользователя (`null`, если
   * пользователь в беседе не состоит). Используется для расчёта `canView`, `canEdit`
   * и вето `immutable: true` при наличии read-only/закрытых бесед (#1711).
   */
  async liveConversationsByFileId(
    fileId: string,
    userId: string,
  ): Promise<ChatFileConversationRow[]> {
    return this.prisma.$queryRaw<ChatFileConversationRow[]>(Prisma.sql`
      SELECT DISTINCT
        c.id AS "conversationId",
        c.type,
        c.permissions,
        c.project_id AS "projectId",
        c.task_id AS "taskId",
        c.entity_closed AS "entityClosed",
        cm.role AS "role"
      FROM message_attachments a
      JOIN messages m ON m.id = a.message_id
      JOIN conversations c ON c.id = m.conversation_id
      LEFT JOIN conversation_members cm
        ON cm.conversation_id = c.id AND cm.user_id = ${userId}::uuid
      WHERE a.file_id = ${fileId}::uuid
        AND a.message_id IS NOT NULL
        AND m.deleted_at IS NULL
        AND NOT m.obliterated
    `);
  }

  /**
   * Все живые проектные каналы (`project_channel` с `project_id IS NOT NULL`), где
   * файл приложен к живому сообщению, включая закрытые и каналы без членства актёра (#1711).
   */
  async projectChannelsByFileId(
    fileId: string,
    userId: string,
  ): Promise<ChatFileProjectChannelRow[]> {
    return this.prisma.$queryRaw<ChatFileProjectChannelRow[]>(Prisma.sql`
      SELECT DISTINCT
        c.project_id AS "projectId",
        c.entity_closed AS "entityClosed",
        (cm.user_id IS NOT NULL) AS "isMember"
      FROM message_attachments a
      JOIN messages m ON m.id = a.message_id
      JOIN conversations c ON c.id = m.conversation_id
      LEFT JOIN conversation_members cm
        ON cm.conversation_id = c.id AND cm.user_id = ${userId}::uuid
      WHERE a.file_id = ${fileId}::uuid
        AND a.message_id IS NOT NULL
        AND m.deleted_at IS NULL
        AND NOT m.obliterated
        AND c.type = 'project_channel'
        AND c.project_id IS NOT NULL
    `);
  }

  /**
   * Проверяет, публиковался ли файл когда-либо в сообщение беседы (включая
   * мягко удалённые сообщения, SEC-19): удаление сообщения не должно возвращать
   * исключённому владельцу доступ к вложению и его версиям.
   */
  async hasAnyClaimedAttachment(fileId: string): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<{ claimed: boolean }[]>(Prisma.sql`
      SELECT EXISTS (
        SELECT 1
        FROM message_attachments
        WHERE file_id = ${fileId}::uuid
          AND message_id IS NOT NULL
      ) AS claimed
    `);
    return rows[0]?.claimed === true;
  }

  /** Участие в беседе (роль; null — не член). */
  async membershipRole(conversationId: string, userId: string): Promise<string | null> {
    const rows = await this.prisma.$queryRaw<MembershipRow[]>(Prisma.sql`
      SELECT role
      FROM conversation_members
      WHERE conversation_id = ${conversationId}::uuid AND user_id = ${userId}::uuid
      LIMIT 1
    `);
    return rows[0]?.role ?? null;
  }
}
