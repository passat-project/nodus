import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  type ChannelThreadAttachmentKind,
  type ChannelThreadItem,
  type ListChannelThreadsQuery,
  type Paginated,
  type UserRef,
} from '@nodus/contracts';
import { z } from 'zod';

import { decodeCursor, encodeCursor } from '../../../core/pagination/cursor.util.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import {
  LETTER_CHAT_READER,
  type LetterChatReader,
} from '../../correspondence/ports/letter-chat-reader.port.js';
import {
  PROJECT_CHAT_READER,
  PROJECT_READER,
  type ProjectChatReader,
  type ProjectReader,
} from '../../projects/ports/project-reader.port.js';
import { TASK_CHAT_READER, type TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import { assertConversationVisibleForAi } from '../conversations/conversation-ai-privacy.js';
import { resolveConversationReadAccess } from '../conversations/conversation-read-access.helper.js';
import { ConversationsRepository } from '../conversations/conversations.repository.js';
import { ChannelThreadsRepository, type ChannelThreadRow } from './channel-threads.repository.js';
import { fallbackRef } from './message-reply-preview.js';
import { normalizeTaskChatActor, type TaskChatActor } from './task-conversation-access.helper.js';

/** Максимальное знаковое 64-битное целое PostgreSQL (`bigint`), защищает `::bigint` от переполнения. */
const INT8_MAX = 9_223_372_036_854_775_807n;

const threadCursorSchema = z.object({
  seq: z
    .string()
    .regex(/^\d{1,19}$/)
    .refine((value) => {
      const parsed = BigInt(value);
      return parsed >= 1n && parsed <= INT8_MAX;
    }, 'Cursor seq out of int8 range'),
});

const ATTACHMENT_KINDS = new Set<ChannelThreadAttachmentKind>([
  'image',
  'video',
  'voice',
  'file',
  'sticker',
]);

/** Безопасно сужает строку вида вложения к контракту (`null`, если неизвестный вид). */
function normalizeAttachmentKind(kind: string | null): ChannelThreadAttachmentKind | null {
  if (!kind) return null;
  return ATTACHMENT_KINDS.has(kind as ChannelThreadAttachmentKind)
    ? (kind as ChannelThreadAttachmentKind)
    : null;
}

/**
 * Сервис панели «Обсуждения» канала (`GET /chat/conversations/:id/threads`, #1955):
 * проверяет доступ единым контуром `resolveConversationReadAccess`, читает страницу
 * тредов по keyset-курсору `last_reply_seq DESC` и батчем гидратирует авторов.
 */
@Injectable()
export class ChannelThreadsService {
  constructor(
    private readonly repo: ChannelThreadsRepository,
    private readonly conversations: ConversationsRepository,
    @Inject(USER_PROFILE_READER) private readonly userProfiles: UserProfileReader,
    @Optional() @Inject(PROJECT_CHAT_READER) private readonly projectChat?: ProjectChatReader,
    @Optional() @Inject(PROJECT_READER) private readonly projectReader?: ProjectReader,
    @Optional() @Inject(TASK_CHAT_READER) private readonly taskChat?: TaskChatReader,
    @Optional() @Inject(LETTER_CHAT_READER) private readonly letterChat?: LetterChatReader,
  ) {}

  /** Возвращает страницу обсуждений канала, отсортированных по последнему ответу сверху. */
  async list(
    actorOrUserId: string | TaskChatActor,
    conversationId: string,
    query: ListChannelThreadsQuery,
  ): Promise<Paginated<ChannelThreadItem>> {
    const actor = normalizeTaskChatActor(actorOrUserId);
    const access = await resolveConversationReadAccess(
      {
        conversations: this.conversations,
        projectChat: this.projectChat,
        taskChat: this.taskChat,
        letterChat: this.letterChat,
      },
      actor,
      conversationId,
    );
    // Облачный ИИ-контур (ADR-0044/0050): fail-closed 404 для конфиденциальных бесед/секретных проектов.
    await assertConversationVisibleForAi(this.conversations, conversationId, {
      letterChat: this.letterChat,
      taskChat: this.taskChat,
      projectReader: this.projectReader,
    });

    const decoded = query.cursor ? decodeCursor(query.cursor, threadCursorSchema) : null;
    const cursorSeq = decoded ? BigInt(decoded.seq) : undefined;
    const limit = query.limit ?? 30;
    const rows = await this.repo.listThreads({
      conversationId,
      userId: actor.id,
      isMember: access.isMember,
      scope: query.scope ?? 'mine',
      cursorSeq,
      limit,
    });

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const authorIds = [
      ...new Set(pageRows.flatMap((r) => [r.root_author_id, r.last_reply_author_id])),
    ];
    const refs =
      authorIds.length > 0
        ? new Map((await this.userProfiles.findRefs(authorIds)).map((u) => [u.id, u]))
        : new Map<string, UserRef>();

    const items = pageRows.map((row) => this.toItem(row, refs));
    const tail = pageRows[pageRows.length - 1];
    const nextCursor =
      hasMore && tail ? encodeCursor({ seq: tail.last_reply_seq.toString() }) : null;

    return { items, nextCursor };
  }

  /** Маппит сырую SQL-строку обсуждения канала в контракт `ChannelThreadItem`. */
  private toItem(row: ChannelThreadRow, refs: ReadonlyMap<string, UserRef>): ChannelThreadItem {
    const rootFormat = row.root_text_format === 'markdown' ? 'markdown' : 'plain';
    const replyFormat = row.last_reply_text_format === 'markdown' ? 'markdown' : 'plain';
    const lastCreatedAt = row.last_reply_created_at.toISOString();
    return {
      threadRootId: row.thread_root_id,
      rootSeq: Number(row.root_seq),
      rootAuthor: refs.get(row.root_author_id) ?? fallbackRef(row.root_author_id),
      rootText: row.root_text,
      rootTextFormat: rootFormat,
      rootDeleted: row.root_deleted_at !== null,
      rootAttachmentKind: normalizeAttachmentKind(row.root_attachment_kind),
      rootCreatedAt: row.root_created_at.toISOString(),
      repliesCount: row.replies_count,
      unreadCount: row.unread_count,
      watching: row.watching,
      lastReply: {
        id: row.last_reply_id,
        seq: Number(row.last_reply_seq),
        author: refs.get(row.last_reply_author_id) ?? fallbackRef(row.last_reply_author_id),
        text: row.last_reply_text,
        textFormat: replyFormat,
        attachmentKind: normalizeAttachmentKind(row.last_reply_attachment_kind),
        createdAt: lastCreatedAt,
      },
      lastActivityAt: lastCreatedAt,
    };
  }
}
