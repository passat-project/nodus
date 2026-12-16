import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';

import { PrismaService } from '../../core/database/prisma.service.js';
import { TASK_CHAT_READER, type TaskChatReader } from '../tasks/ports/task-chat-reader.port.js';
import type {
  ChatConversationRef,
  ChatConversationState,
  ChatMemberState,
  ChatMembershipReader,
} from './membership-reader.port.js';

interface MemberStateRow {
  user_id: string;
  muted: boolean;
  snoozed: boolean;
  following: boolean;
  last_read_seq: bigint;
  last_read_at: Date | null;
}

interface ConversationStateRow {
  type: string;
  title: string | null;
}

/** Реализация read-порта членства (таблицы чата — только из модуля chat). */
@Injectable()
export class MembershipReaderProvider implements ChatMembershipReader {
  constructor(
    private readonly prisma: PrismaService,
    // Гейтованный набор решающего (#952) — через порт задач, не таблицу.
    @Inject(TASK_CHAT_READER) private readonly taskChat: TaskChatReader,
  ) {}

  async conversationState(conversationId: string): Promise<ChatConversationState | null> {
    const conversation = await this.prisma.$queryRaw<ConversationStateRow[]>(Prisma.sql`
      SELECT type, title FROM conversations WHERE id = ${conversationId}::uuid
    `);
    if (conversation.length === 0) return null;
    const members = await this.prisma.$queryRaw<MemberStateRow[]>(Prisma.sql`
      SELECT user_id, muted, snoozed, following, last_read_seq, last_read_at FROM conversation_members
      WHERE conversation_id = ${conversationId}::uuid AND hidden = false
    `);
    return {
      type: conversation[0]!.type as ChatConversationState['type'],
      title: conversation[0]!.title,
      members: members.map((m) => ({
        userId: m.user_id,
        muted: m.muted,
        snoozed: m.snoozed,
        following: m.following,
        lastReadSeq: Number(m.last_read_seq),
        lastReadAt: m.last_read_at?.toISOString() ?? null,
      })),
    };
  }

  /** Точечный PK-запрос состояния участника для `WebPushWorker` (#1624):
   *  не загружает весь состав большой группы на каждую отложенную джобу. */
  async memberState(conversationId: string, userId: string): Promise<ChatMemberState | null> {
    const rows = await this.prisma.$queryRaw<MemberStateRow[]>(Prisma.sql`
      SELECT user_id, muted, snoozed, following, last_read_seq, last_read_at
      FROM conversation_members
      WHERE conversation_id = ${conversationId}::uuid
        AND user_id = ${userId}::uuid
        AND hidden = false
    `);
    const m = rows[0];
    if (!m) return null;
    return {
      userId: m.user_id,
      muted: m.muted,
      snoozed: m.snoozed,
      following: m.following,
      lastReadSeq: Number(m.last_read_seq),
      lastReadAt: m.last_read_at?.toISOString() ?? null,
    };
  }

  async threadWatcherIds(threadRootId: string): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ user_id: string }[]>(Prisma.sql`
      SELECT user_id FROM thread_participants WHERE thread_root_id = ${threadRootId}::uuid
    `);
    return rows.map((r) => r.user_id);
  }

  /** Читаемые беседы (#952): членство без hidden (архив доступен) ∪ чаты
   *  задач, где пользователь — решающий и задача ему видима. */
  async readableConversationIds(userId: string): Promise<string[]> {
    const memberships = await this.prisma.conversationMember.findMany({
      where: { userId },
      select: { conversationId: true },
    });
    const ids = new Set(memberships.map((m) => m.conversationId));
    const deciderTaskIds = await this.taskChat.deciderTaskIds(userId);
    if (deciderTaskIds.length > 0) {
      const taskChats = await this.prisma.conversation.findMany({
        where: { taskId: { in: deciderTaskIds } },
        select: { id: true },
      });
      for (const chat of taskChats) ids.add(chat.id);
    }
    return [...ids];
  }

  async conversationRefs(ids: string[]): Promise<ChatConversationRef[]> {
    if (ids.length === 0) return [];
    const rows = await this.prisma.conversation.findMany({
      where: { id: { in: ids } },
      select: { id: true, type: true, title: true, taskId: true, letterId: true },
    });
    return rows.map((row) => ({
      id: row.id,
      type: row.type as ChatConversationRef['type'],
      title: row.title,
      taskId: row.taskId,
      letterId: row.letterId,
    }));
  }

  /** Id писем страницы, в беседах которых у пользователя есть непрочитанные
   *  сообщения других сотрудников (#465: индикатор «Новое в чате» в строке). */
  async unreadLetterIds(
    userId: string,
    letterIds: readonly string[],
  ): Promise<ReadonlySet<string>> {
    if (letterIds.length === 0) return new Set();
    const unique = [...new Set(letterIds)];
    const rows = await this.prisma.$queryRaw<{ letter_id: string }[]>(Prisma.sql`
      SELECT DISTINCT c.letter_id
      FROM conversations c
      JOIN conversation_members cm
        ON cm.conversation_id = c.id AND cm.user_id = ${userId}::uuid
      WHERE c.letter_id = ANY(ARRAY[${Prisma.join(unique.map((id) => Prisma.sql`${id}::uuid`))}]::uuid[])
        AND EXISTS (
          SELECT 1 FROM messages m
          WHERE m.conversation_id = c.id
            AND m.deleted_at IS NULL
            AND m.author_id <> ${userId}::uuid
            AND m.seq > cm.last_read_seq
        )
    `);
    return new Set(rows.map((r) => r.letter_id));
  }
}
