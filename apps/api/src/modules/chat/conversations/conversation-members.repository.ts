import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/**
 * Запись участия в беседах (`conversation_members`): персональные настройки
 * списка, снятие отметки snooze при прочтении/раскрытие hidden активностью,
 * состав (добавление, роль, исключение). Чтение участия — ConversationsRepository.
 * Выделено из ConversationsRepository (I5: файл агрегата перерос 500 строк).
 */
@Injectable()
export class ConversationMembersRepository {
  constructor(private readonly prisma: PrismaService) {}

  private client(tx?: TransactionClient): PrismaService | TransactionClient {
    return tx ?? this.prisma;
  }

  /** Персональные настройки списка (`pinned`, `muted`, `mutedUntil`, `muteMode`, `snoozed`, `hidden`, #2021).
   *  Нормализует взаимоисключающие режимы тишины:
   *  - `muted: true` → постоянный mute (`muted=true, muted_until=NULL, mute_mode='all'`);
   *  - `mutedUntil: '<iso>'` → временный mute (`muted=false, muted_until=<ts>, mute_mode='all'`);
   *  - `muteMode: 'sound_only'` → попапы без звука (`muted=false, muted_until=NULL, mute_mode='sound_only'`);
   *  - `muted: false` (без `mutedUntil`/`sound_only`) → полное включение (`muted=false, muted_until=NULL, mute_mode='all'`). */
  async updateMemberSettings(
    conversationId: string,
    userId: string,
    patch: {
      pinned?: boolean;
      muted?: boolean;
      mutedUntil?: string | null;
      muteMode?: 'all' | 'sound_only';
      snoozed?: boolean;
      hidden?: boolean;
    },
    tx?: TransactionClient,
  ): Promise<void> {
    const client = this.client(tx);
    const sets: Prisma.Sql[] = [];
    if (patch.pinned !== undefined) sets.push(Prisma.sql`pinned = ${patch.pinned}`);
    if (patch.muted === true) {
      sets.push(Prisma.sql`muted = true`);
      sets.push(Prisma.sql`muted_until = NULL`);
      sets.push(Prisma.sql`mute_mode = 'all'`);
    } else if (typeof patch.mutedUntil === 'string') {
      sets.push(Prisma.sql`muted = false`);
      sets.push(Prisma.sql`muted_until = ${new Date(patch.mutedUntil)}::timestamptz`);
      sets.push(Prisma.sql`mute_mode = 'all'`);
    } else if (patch.muteMode === 'sound_only') {
      sets.push(Prisma.sql`muted = false`);
      sets.push(Prisma.sql`muted_until = NULL`);
      sets.push(Prisma.sql`mute_mode = 'sound_only'`);
    } else {
      if (patch.muted === false) {
        sets.push(Prisma.sql`muted = false`);
        sets.push(Prisma.sql`muted_until = NULL`);
        sets.push(Prisma.sql`mute_mode = 'all'`);
      } else {
        if (patch.mutedUntil === null) sets.push(Prisma.sql`muted_until = NULL`);
        if (patch.muteMode === 'all') sets.push(Prisma.sql`mute_mode = 'all'`);
      }
    }
    if (patch.snoozed !== undefined) sets.push(Prisma.sql`snoozed = ${patch.snoozed}`);
    if (patch.hidden !== undefined) sets.push(Prisma.sql`hidden = ${patch.hidden}`);
    if (sets.length === 0) return;
    await client.$executeRaw(Prisma.sql`
      UPDATE conversation_members SET ${Prisma.join(sets, ', ')}, updated_at = now()
      WHERE conversation_id = ${conversationId}::uuid AND user_id = ${userId}::uuid
    `);
  }

  /**
   * Снимает «Посмотреть позже» (`snoozed`) у одного участника при прочтении
   * беседы/треда (#1960). Возвращает `true`, только если отметка реально была
   * снята (для outbox-события `chat.user_state_changed`).
   */
  async clearSnoozedForUser(
    conversationId: string,
    userId: string,
    tx?: TransactionClient,
  ): Promise<boolean> {
    const client = this.client(tx);
    const count = await client.$executeRaw(Prisma.sql`
      UPDATE conversation_members SET snoozed = false, updated_at = now()
      WHERE conversation_id = ${conversationId}::uuid
        AND user_id = ${userId}::uuid
        AND snoozed
    `);
    return count > 0;
  }

  /**
   * Активность раскрывает беседу у ВСЕХ скрывших её участников (модель
   * Битрикс24, #103): чужая/своя отправка и пересылка возвращают беседу в
   * список — скрывают только «старые» чаты, чтобы не висели сверху. Той же
   * транзакцией, что и активность; список с `hidden=false` подхватит сам.
   */
  async revealHidden(conversationId: string, tx?: TransactionClient): Promise<void> {
    const client = this.client(tx);
    await client.$executeRaw(Prisma.sql`
      UPDATE conversation_members SET hidden = false, updated_at = now()
      WHERE conversation_id = ${conversationId}::uuid AND hidden
    `);
  }

  /** Добавление участников (#186): идемпотентно (ON CONFLICT DO NOTHING),
   *  возвращает фактически вставленные id (для события member_added). */
  async addMembers(
    conversationId: string,
    userIds: string[],
    tx?: TransactionClient,
  ): Promise<string[]> {
    const client = this.client(tx);
    if (userIds.length === 0) return [];
    const values = Prisma.join(
      userIds.map(
        (userId) => Prisma.sql`(${conversationId}::uuid, ${userId}::uuid, 'member', now())`,
      ),
      ',',
    );
    const rows = await client.$queryRaw<{ user_id: string }[]>(Prisma.sql`
      INSERT INTO conversation_members (conversation_id, user_id, role, updated_at)
      VALUES ${values}
      ON CONFLICT (conversation_id, user_id) DO NOTHING
      RETURNING user_id
    `);
    return rows.map((row) => row.user_id);
  }

  /** Смена роли участника (модератор ⇄ участник, #186; автопередача владельца при выходе, #1687); 0 строк — не член. */
  async updateMemberRole(
    conversationId: string,
    userId: string,
    role: 'owner' | 'admin' | 'member',
    tx?: TransactionClient,
  ): Promise<boolean> {
    const client = this.client(tx);
    const count = await client.$executeRaw(Prisma.sql`
      UPDATE conversation_members SET role = ${role}, updated_at = now()
      WHERE conversation_id = ${conversationId}::uuid AND user_id = ${userId}::uuid
    `);
    return count > 0;
  }

  /**
   * Кандидаты на автоматическую передачу роли `owner` при выходе владельца (#1687):
   * приоритет — модератор (`admin`), затем обычный участник (`member`), внутри роли —
   * самый ранний по дате вступления (детерминированно `joined_at ASC, user_id ASC`).
   * Фильтрацию по активному статусу (`users.status = 'active'`) выполняет сервис
   * через read-порт `USER_PROFILE_READER` (I3/I6).
   */
  async listNextOwnerCandidates(
    conversationId: string,
    excludeUserId: string,
    tx: TransactionClient,
    limit = 200,
  ): Promise<string[]> {
    const rows = await tx.$queryRaw<{ user_id: string }[]>(Prisma.sql`
      SELECT user_id
      FROM conversation_members
      WHERE conversation_id = ${conversationId}::uuid
        AND user_id <> ${excludeUserId}::uuid
      ORDER BY CASE role WHEN 'admin' THEN 0 ELSE 1 END, joined_at ASC, user_id ASC
      LIMIT ${limit}
    `);
    return rows.map((row) => row.user_id);
  }

  /** Исключение участника (#186): строка участия + черновик (user-FK нет —
   *  чистим явно); 0 строк — не член. */
  async removeMember(
    conversationId: string,
    userId: string,
    tx?: TransactionClient,
  ): Promise<boolean> {
    const client = this.client(tx);
    const count = await client.$executeRaw(Prisma.sql`
      DELETE FROM conversation_members
      WHERE conversation_id = ${conversationId}::uuid AND user_id = ${userId}::uuid
    `);
    if (count === 0) return false;
    await client.$executeRaw(Prisma.sql`
      DELETE FROM conversation_drafts
      WHERE conversation_id = ${conversationId}::uuid AND user_id = ${userId}::uuid
    `);
    // Чистим подписки и квитанции тредов беседы строго в глобальном порядке
    // блокировок (`conversation_members` → `thread_participants` → `thread_reads`),
    // чтобы не плодить ABBA-deadlock с `readConversation` и не воскрешать
    // «Просмотрено» при повторном возвращении участника (#1516).
    await client.$executeRaw(Prisma.sql`
      DELETE FROM thread_participants
      WHERE user_id = ${userId}::uuid
        AND thread_root_id IN (
          SELECT id FROM messages WHERE conversation_id = ${conversationId}::uuid
        )
    `);
    await client.$executeRaw(Prisma.sql`
      DELETE FROM thread_reads
      WHERE user_id = ${userId}::uuid
        AND thread_root_id IN (
          SELECT id FROM messages WHERE conversation_id = ${conversationId}::uuid
        )
    `);
    // Чистим непросмотренные реакции выбывшего участника в этой беседе (#1845),
    // чтобы не копить сиротские строки и не возвращать старые сердечки при повторном входе.
    await client.$executeRaw(Prisma.sql`
      DELETE FROM unread_message_reactions
      WHERE conversation_id = ${conversationId}::uuid
        AND recipient_id = ${userId}::uuid
    `);
    return true;
  }

  /** Переключает подписку `following` для одного участника (`POST /follow`, #456). */
  async setFollowing(
    conversationId: string,
    userId: string,
    following: boolean,
    tx?: TransactionClient,
  ): Promise<boolean> {
    const count = await this.client(tx).$executeRaw(Prisma.sql`
      UPDATE conversation_members SET following = ${following}, updated_at = now()
      WHERE conversation_id = ${conversationId}::uuid AND user_id = ${userId}::uuid
    `);
    return count > 0;
  }

  /** Включает/выключает `following` группе участников (автор и @упомянутые в `project_node`, #456). */
  async setFollowingMany(
    conversationId: string,
    userIds: readonly string[],
    following: boolean,
    tx?: TransactionClient,
  ): Promise<void> {
    const unique = [...new Set(userIds)];
    if (unique.length === 0) return;
    await this.client(tx).$executeRaw(Prisma.sql`
      UPDATE conversation_members SET following = ${following}, updated_at = now()
      WHERE conversation_id = ${conversationId}::uuid
        AND user_id = ANY(${unique}::uuid[])
        AND following IS DISTINCT FROM ${following}
    `);
  }

  /**
   * Список всех не-личных бесед (`type <> 'direct'`, без системных корпоративных чатов),
   * в которых состоит пользователь — для полного исключения при деактивации/удалении (#1711).
   */
  async listNonDirectConversationIdsForUser(userId: string): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ conversation_id: string }[]>(Prisma.sql`
      SELECT cm.conversation_id
      FROM conversation_members cm
      JOIN conversations c ON c.id = cm.conversation_id
      WHERE cm.user_id = ${userId}::uuid
        AND c.type <> 'direct'
        AND c.system_key IS NULL
      ORDER BY cm.conversation_id ASC
    `);
    return rows.map((row) => row.conversation_id);
  }
}
