import { Inject, Injectable, Optional } from '@nestjs/common';

import { PrismaService } from '../../core/database/prisma.service.js';
import { USER_PROFILE_READER, type UserProfileReader } from '../../core/ports/user-profile.port.js';
import { Prisma } from '../../generated/prisma/client.js';
import {
  LETTER_CHAT_READER,
  type LetterChatReader,
} from '../correspondence/ports/letter-chat-reader.port.js';
import { PROJECT_READER, type ProjectReader } from '../projects/ports/project-reader.port.js';
import { TASK_CHAT_READER, type TaskChatReader } from '../tasks/ports/task-chat-reader.port.js';
import {
  buildEmptyChatScopeSnapshot,
  buildLoadedChatScopeSnapshot,
  EPISODE_MESSAGE_SELECT,
  mapRawEpisodeMessage,
  resolveChatConversationMeta,
  type RawEpisodeMessage,
} from './chat-episode-reader.helpers.js';
import { fetchThreadScopeSelection } from './chat-episode-thread.repository.js';
import {
  fetchPivotWindowSelection,
  fetchTailWindowSelection,
} from './chat-episode-window.repository.js';
import type {
  ChatConversationMeta,
  ChatEpisodeMessage,
  ChatEpisodeReader,
  ChatEpisodeScopeSnapshot,
  ChatMainFeedBatch,
  ChatMessageEmbedTarget,
} from './chat-episode-reader.port.js';

/** Размер страницы курсорного обхода корней тредов беседы (I7). */
const DEFAULT_THREAD_ROOTS_PAGE_LIMIT = 500;

/**
 * Реализация read-порта `CHAT_EPISODE_READER` внутри модуля `chat` (#1269, ADR-0012/ADR-0050).
 * Изолирует таблицы чата (I3), fail-closed проверяет конфиденциальность родителя и
 * гарантирует инвариантные границы окон по `isChatEpisodeBoundary`.
 */
@Injectable()
export class ChatEpisodeReaderProvider implements ChatEpisodeReader {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(USER_PROFILE_READER) private readonly users: UserProfileReader,
    @Optional() @Inject(TASK_CHAT_READER) private readonly taskChat?: TaskChatReader,
    @Optional() @Inject(LETTER_CHAT_READER) private readonly letterChat?: LetterChatReader,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
  ) {}

  async resolveMessageTargets(messageId: string): Promise<ChatMessageEmbedTarget | null> {
    const row = await this.prisma.message.findUnique({
      where: { id: messageId },
      select: { conversationId: true, threadRootId: true },
    });
    if (!row) return null;
    const meta = await this.loadConversationMeta(row.conversationId);
    const confidential = meta.confidential || meta.deleted;
    if (row.threadRootId !== null) {
      return {
        conversationId: row.conversationId,
        threadRootId: row.threadRootId,
        hasThreadReplies: false,
        confidential,
      };
    }
    const firstReply = confidential
      ? null
      : await this.prisma.message.findFirst({
          where: {
            conversationId: row.conversationId,
            threadRootId: messageId,
            deletedAt: null,
            obliterated: false,
          },
          select: { id: true },
        });
    return {
      conversationId: row.conversationId,
      threadRootId: null,
      hasThreadReplies: firstReply !== null,
      confidential,
    };
  }

  async loadConversationMeta(conversationId: string): Promise<ChatConversationMeta> {
    const conv = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { type: true, title: true, taskId: true, letterId: true, projectId: true },
    });
    return resolveChatConversationMeta(conv, {
      taskChat: this.taskChat,
      letterChat: this.letterChat,
      projects: this.projects,
    });
  }

  async loadThreadScope(
    conversationId: string,
    threadRootId: string,
    opts?: { pivotMessageId?: string },
  ): Promise<ChatEpisodeScopeSnapshot> {
    const meta = await this.loadConversationMeta(conversationId);
    if (meta.deleted || meta.confidential) {
      return buildEmptyChatScopeSnapshot(conversationId, threadRootId, meta, [threadRootId]);
    }
    const [rootRow, selection] = await Promise.all([
      this.prisma.message.findUnique({
        where: { id: threadRootId },
        select: EPISODE_MESSAGE_SELECT,
      }),
      fetchThreadScopeSelection(this.prisma, conversationId, threadRootId, opts),
    ]);
    const aliveRoot =
      selection.attachRoot &&
      rootRow &&
      rootRow.conversationId === conversationId &&
      rootRow.deletedAt === null &&
      !rootRow.obliterated
        ? rootRow
        : null;
    const authorNames = await this.loadAuthorNames(
      aliveRoot ? [aliveRoot, ...selection.rows] : selection.rows,
    );
    return buildLoadedChatScopeSnapshot({
      conversationId,
      threadRootId,
      meta,
      rootRow: aliveRoot,
      rows: selection.rows,
      authorNames,
      coveredMessageIds: selection.coveredMessageIds,
      truncated: selection.truncated,
      splitBySubBucket: selection.splitBySubBucket,
      subBucketBeforeMs: selection.subBucketBeforeMs,
      isThreadHead: selection.isThreadHead,
    });
  }

  async loadMainWindowScope(
    conversationId: string,
    opts: { pivotMessageId?: string; gapMs: number },
  ): Promise<ChatEpisodeScopeSnapshot> {
    const meta = await this.loadConversationMeta(conversationId);
    if (meta.deleted || meta.confidential) {
      return buildEmptyChatScopeSnapshot(
        conversationId,
        null,
        meta,
        opts.pivotMessageId ? [opts.pivotMessageId] : [],
      );
    }
    const selection = opts.pivotMessageId
      ? await fetchPivotWindowSelection(
          this.prisma,
          conversationId,
          opts.pivotMessageId,
          opts.gapMs,
        )
      : await fetchTailWindowSelection(this.prisma, conversationId, opts.gapMs);
    const authorNames = await this.loadAuthorNames(selection.rows);
    return buildLoadedChatScopeSnapshot({
      conversationId,
      threadRootId: null,
      meta,
      rows: selection.rows,
      authorNames,
      coveredMessageIds: selection.coveredMessageIds,
      truncated: selection.truncated,
      splitBySubBucket: selection.splitBySubBucket,
      subBucketBeforeMs: selection.subBucketBeforeMs,
    });
  }

  async loadMainMessagesByIds(
    conversationId: string,
    messageIds: readonly string[],
  ): Promise<ChatEpisodeMessage[]> {
    const uniqueIds = [...new Set(messageIds)];
    if (uniqueIds.length === 0) return [];
    const rows = await this.prisma.message.findMany({
      where: {
        conversationId,
        id: { in: uniqueIds },
        threadRootId: null,
        kind: { not: 'system' },
        deletedAt: null,
        obliterated: false,
      },
      orderBy: [{ seq: 'asc' }, { id: 'asc' }],
      select: EPISODE_MESSAGE_SELECT,
    });
    const authorNames = await this.loadAuthorNames(rows);
    return rows
      .map((row) => mapRawEpisodeMessage(row, authorNames))
      .filter((msg): msg is ChatEpisodeMessage => msg !== null);
  }

  async loadMainFeedBatch(
    conversationId: string,
    afterSeq: number | null,
    limit: number,
  ): Promise<ChatMainFeedBatch> {
    const meta = await this.loadConversationMeta(conversationId);
    if (meta.deleted || meta.confidential) {
      return {
        conversationId,
        conversationType: meta.type,
        conversationLabel: meta.label,
        confidential: meta.confidential,
        deleted: meta.deleted,
        messages: [],
        nextAfterSeq: null,
      };
    }
    const safeLimit = Math.max(1, Math.min(500, Math.trunc(Number.isFinite(limit) ? limit : 250)));
    const rows = await this.prisma.message.findMany({
      where: {
        conversationId,
        threadRootId: null,
        kind: { not: 'system' },
        deletedAt: null,
        obliterated: false,
        ...(afterSeq !== null ? { seq: { gt: BigInt(afterSeq) } } : {}),
      },
      orderBy: [{ seq: 'asc' }, { id: 'asc' }],
      take: safeLimit,
      select: EPISODE_MESSAGE_SELECT,
    });
    const authorNames = await this.loadAuthorNames(rows);
    const last = rows[rows.length - 1];
    return {
      conversationId,
      conversationType: meta.type,
      conversationLabel: meta.label,
      confidential: false,
      deleted: false,
      messages: rows
        .map((row) => mapRawEpisodeMessage(row, authorNames))
        .filter((msg): msg is ChatEpisodeMessage => msg !== null),
      nextAfterSeq: rows.length === safeLimit && last ? Number(last.seq) : null,
    };
  }

  /**
   * Постранично возвращает отсортированные `thread_root_id` нативным SQL `SELECT DISTINCT ... LIMIT`
   * по partial-индексу `messages_conv_thread_root_idx` (без Prisma in-memory `distinct` и OOM, I7, #1269).
   */
  async listThreadRootIds(
    conversationId: string,
    afterRootId?: string | null,
    limit = DEFAULT_THREAD_ROOTS_PAGE_LIMIT,
  ): Promise<string[]> {
    const safeLimit = Math.max(
      1,
      Math.min(1_000, Math.trunc(Number.isFinite(limit) ? limit : DEFAULT_THREAD_ROOTS_PAGE_LIMIT)),
    );
    const cursorFilter = afterRootId
      ? Prisma.sql`AND thread_root_id > ${afterRootId}::uuid`
      : Prisma.empty;
    const rows = await this.prisma.$queryRaw<Array<{ thread_root_id: string }>>(Prisma.sql`
      SELECT DISTINCT thread_root_id
      FROM messages
      WHERE conversation_id = ${conversationId}::uuid
        AND thread_root_id IS NOT NULL
        ${cursorFilter}
        AND deleted_at IS NULL
        AND NOT obliterated
      ORDER BY thread_root_id ASC
      LIMIT ${safeLimit}
    `);
    return rows.map((row) => row.thread_root_id);
  }

  /** Батчево разрешает имена авторов сообщений без N+1 запросов. */
  private async loadAuthorNames(rows: readonly RawEpisodeMessage[]): Promise<Map<string, string>> {
    const authorIds = [...new Set(rows.map((row) => row.authorId))];
    if (authorIds.length === 0) return new Map();
    const refs = await this.users.findRefs(authorIds);
    return new Map(refs.map((ref) => [ref.id, ref.displayName.trim()]));
  }
}
