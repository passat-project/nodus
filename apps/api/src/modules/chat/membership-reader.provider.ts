import { Inject, Injectable, Optional } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';

import { PrismaService } from '../../core/database/prisma.service.js';
import { FeatureFlagService } from '../../core/feature-flags/feature-flag.service.js';
import { USER_PROFILE_READER, type UserProfileReader } from '../../core/ports/user-profile.port.js';
import {
  LETTER_CHAT_READER,
  type LetterChatReader,
} from '../correspondence/ports/letter-chat-reader.port.js';
import { TASK_CHAT_READER, type TaskChatReader } from '../tasks/ports/task-chat-reader.port.js';
import type {
  ChatConversationRef,
  ChatConversationState,
  ChatMemberState,
  ChatMembershipReader,
  ChatThreadReadCursor,
  ReadableConversationsOptions,
} from './membership-reader.port.js';

interface MemberStateRow {
  user_id: string;
  muted: boolean;
  muted_until: Date | null;
  mute_mode: string;
  snoozed: boolean;
  following: boolean;
  last_read_seq: bigint;
  last_read_at: Date | null;
  last_feed_read_seq: bigint;
  last_feed_read_at: Date | null;
}

interface ThreadReadRow {
  user_id: string;
  last_read_seq: bigint;
  last_read_at: Date | null;
}

interface ConversationStateRow {
  type: string;
  title: string | null;
  task_id: string | null;
  letter_id: string | null;
}

/** Реализация read-порта членства (таблицы чата — только из модуля chat). */
@Injectable()
export class MembershipReaderProvider implements ChatMembershipReader {
  constructor(
    private readonly prisma: PrismaService,
    // Гейтованный набор решающего (#952) — через порт задач, не таблицу.
    @Inject(TASK_CHAT_READER) private readonly taskChat: TaskChatReader,
    @Optional() private readonly flags?: FeatureFlagService,
    @Optional() @Inject(USER_PROFILE_READER) private readonly userProfiles?: UserProfileReader,
    @Optional() @Inject(LETTER_CHAT_READER) private readonly letterChat?: LetterChatReader,
  ) {}

  async conversationState(conversationId: string): Promise<ChatConversationState | null> {
    const conversation = await this.prisma.$queryRaw<ConversationStateRow[]>(Prisma.sql`
      SELECT type, title, task_id, letter_id FROM conversations WHERE id = ${conversationId}::uuid
    `);
    if (conversation.length === 0) return null;
    const conv = conversation[0]!;
    // Для чатов задач и писем `conversations.title` = NULL — подтягиваем название сущности через read-порт (#2021),
    // чтобы в Центре уведомлений (вкладка «Чаты задач»), тостах и пушах сразу было видно, о какой задаче речь.
    let resolvedTitle = conv.title;
    if (
      !resolvedTitle &&
      conv.type === 'task' &&
      conv.task_id &&
      typeof this.taskChat?.refs === 'function'
    ) {
      const [ref] = await this.taskChat.refs([conv.task_id]);
      resolvedTitle = ref?.title ?? null;
    } else if (
      !resolvedTitle &&
      conv.type === 'letter' &&
      conv.letter_id &&
      typeof this.letterChat?.refs === 'function'
    ) {
      const [ref] = await this.letterChat.refs([conv.letter_id]);
      resolvedTitle = ref?.subject || ref?.regNumber || null;
    }
    const members = await this.prisma.$queryRaw<MemberStateRow[]>(Prisma.sql`
      SELECT user_id, muted, muted_until, mute_mode, snoozed, following, last_read_seq, last_read_at,
             last_feed_read_seq, last_feed_read_at
      FROM conversation_members
      WHERE conversation_id = ${conversationId}::uuid AND hidden = false
    `);
    // Уволенные остаются в `conversation_members` (#1686), но НЕ получают уведомлений и `UrgentRepeatQueue`.
    const activeIds =
      this.userProfiles && members.length > 0
        ? new Set(await this.userProfiles.filterActiveUserIds(members.map((m) => m.user_id)))
        : null;
    const activeMembers = activeIds ? members.filter((m) => activeIds.has(m.user_id)) : members;
    return {
      type: conv.type as ChatConversationState['type'],
      title: resolvedTitle,
      members: activeMembers.map((m) => ({
        userId: m.user_id,
        muted: m.muted,
        mutedUntil: m.muted_until?.toISOString() ?? null,
        muteMode: m.mute_mode === 'sound_only' ? 'sound_only' : 'all',
        snoozed: m.snoozed,
        following: m.following,
        lastReadSeq: Number(m.last_read_seq),
        lastReadAt: m.last_read_at?.toISOString() ?? null,
        lastFeedReadSeq: Number(m.last_feed_read_seq),
        lastFeedReadAt: m.last_feed_read_at?.toISOString() ?? null,
      })),
    };
  }

  /** Точечный PK-запрос состояния участника для `WebPushWorker` (#1624):
   *  не загружает весь состав большой группы на каждую отложенную джобу.
   *  При переданном `threadRootId` подставляет изолированный курсор из `thread_reads`. */
  async memberState(
    conversationId: string,
    userId: string,
    threadRootId?: string | null,
  ): Promise<ChatMemberState | null> {
    const rows = await this.prisma.$queryRaw<MemberStateRow[]>(Prisma.sql`
      SELECT user_id, muted, muted_until, mute_mode, snoozed, following, last_read_seq, last_read_at,
             last_feed_read_seq, last_feed_read_at
      FROM conversation_members
      WHERE conversation_id = ${conversationId}::uuid
        AND user_id = ${userId}::uuid
        AND hidden = false
    `);
    const m = rows[0];
    if (!m) return null;
    if (this.userProfiles) {
      const active = await this.userProfiles.filterActiveUserIds([userId]);
      if (active.length === 0) return null;
    }
    let lastReadSeq = Number(m.last_read_seq);
    let lastReadAt = m.last_read_at?.toISOString() ?? null;
    if (threadRootId) {
      const threadRows = await this.prisma.$queryRaw<Omit<ThreadReadRow, 'user_id'>[]>(Prisma.sql`
        SELECT last_read_seq, last_read_at FROM thread_reads
        WHERE thread_root_id = ${threadRootId}::uuid AND user_id = ${userId}::uuid
      `);
      const tr = threadRows[0];
      lastReadSeq = tr ? Number(tr.last_read_seq) : 0;
      lastReadAt = tr?.last_read_at?.toISOString() ?? null;
    }
    return {
      userId: m.user_id,
      muted: m.muted,
      mutedUntil: m.muted_until?.toISOString() ?? null,
      muteMode: m.mute_mode === 'sound_only' ? 'sound_only' : 'all',
      snoozed: m.snoozed,
      following: m.following,
      lastReadSeq,
      lastReadAt,
      lastFeedReadSeq: Number(m.last_feed_read_seq),
      lastFeedReadAt: m.last_feed_read_at?.toISOString() ?? null,
    };
  }

  async threadWatcherIds(threadRootId: string): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ user_id: string }[]>(Prisma.sql`
      SELECT user_id FROM thread_participants WHERE thread_root_id = ${threadRootId}::uuid
    `);
    const ids = rows.map((r) => r.user_id);
    if (!this.userProfiles || ids.length === 0) return ids;
    return this.userProfiles.filterActiveUserIds(ids);
  }

  /** Курсоры чтения ответов конкретного треда (`thread_reads`) для `buildInsertsFromEditedEvent` (#1624). */
  async threadReadCursors(
    threadRootId: string,
  ): Promise<ReadonlyMap<string, ChatThreadReadCursor>> {
    const rows = await this.prisma.$queryRaw<ThreadReadRow[]>(Prisma.sql`
      SELECT user_id, last_read_seq, last_read_at
      FROM thread_reads
      WHERE thread_root_id = ${threadRootId}::uuid
    `);
    const result = new Map<string, ChatThreadReadCursor>();
    for (const r of rows) {
      result.set(r.user_id, {
        lastReadSeq: Number(r.last_read_seq),
        lastReadAt: r.last_read_at?.toISOString() ?? null,
      });
    }
    return result;
  }

  /** Читаемые беседы (#952, #1709): членство без hidden (архив доступен) ∪ чаты
   *  задач, где пользователь — решающий и задача ему видима; с исключением
   *  скрытых секретных проектов и отключённых доменных модулей (I10). */
  async readableConversationIds(
    userId: string,
    opts?: ReadableConversationsOptions,
  ): Promise<string[]> {
    const [tasksEnabled, correspondenceEnabled, projectsEnabled] = await Promise.all([
      opts?.enabledDomains?.tasks !== undefined
        ? opts.enabledDomains.tasks
        : this.flags
          ? this.flags.isEnabled('tasks')
          : true,
      opts?.enabledDomains?.correspondence !== undefined
        ? opts.enabledDomains.correspondence
        : this.flags
          ? this.flags.isEnabled('correspondence')
          : true,
      opts?.enabledDomains?.projects !== undefined
        ? opts.enabledDomains.projects
        : this.flags
          ? this.flags.isEnabled('projects')
          : true,
    ]);
    const excludedTypes: string[] = [];
    if (!tasksEnabled) excludedTypes.push('task');
    if (!correspondenceEnabled) excludedTypes.push('letter');
    if (!projectsEnabled) excludedTypes.push('project_channel', 'project_chat', 'project_node');

    const hiddenProjectIds = [...new Set(opts?.hiddenProjectIds ?? [])];
    const memberships = await this.prisma.conversationMember.findMany({
      where: {
        userId,
        ...(excludedTypes.length > 0 || hiddenProjectIds.length > 0
          ? {
              conversation: {
                ...(excludedTypes.length > 0 ? { type: { notIn: excludedTypes } } : {}),
                // Явный `OR` с веткой `projectId: null` (без `NOT (...)`) исключает SQL 3-valued NULL-ловушку
                // для бесед задач без проекта (`project_id IS NULL`).
                ...(hiddenProjectIds.length > 0
                  ? {
                      OR: [
                        {
                          type: {
                            notIn: ['task', 'project_channel', 'project_chat', 'project_node'],
                          },
                        },
                        { projectId: null },
                        { projectId: { notIn: hiddenProjectIds } },
                      ],
                    }
                  : {}),
              },
            }
          : {}),
      },
      select: { conversationId: true },
    });
    const ids = new Set(memberships.map((m) => m.conversationId));
    if (tasksEnabled) {
      const deciderTaskIds = await this.taskChat.deciderTaskIds(userId);
      if (deciderTaskIds.length > 0) {
        const taskChats = await this.prisma.conversation.findMany({
          where: {
            taskId: { in: deciderTaskIds },
            ...(hiddenProjectIds.length > 0
              ? { OR: [{ projectId: null }, { projectId: { notIn: hiddenProjectIds } }] }
              : {}),
          },
          select: { id: true },
        });
        for (const chat of taskChats) ids.add(chat.id);
      }
    }
    return [...ids];
  }

  async conversationRefs(ids: string[]): Promise<ChatConversationRef[]> {
    if (ids.length === 0) return [];
    const rows = await this.prisma.conversation.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        type: true,
        title: true,
        taskId: true,
        letterId: true,
        userMin: true,
        userMax: true,
      },
    });
    return rows.map((row) => ({
      id: row.id,
      type: row.type as ChatConversationRef['type'],
      title: row.title,
      taskId: row.taskId,
      letterId: row.letterId,
      ...(row.type === 'direct' && row.userMin !== null && row.userMin === row.userMax
        ? { isSelfNotes: true }
        : {}),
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
