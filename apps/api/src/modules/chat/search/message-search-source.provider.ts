import { Inject, Injectable, Optional } from '@nestjs/common';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import {
  collectOcrAttachmentFileIds,
  isFailClosedConversation,
  mapMessageRowToSearchDocuments,
} from './message-search-source.helpers.js';
import { FileAccessRegistry } from '../../../core/ports/file-access.registry.js';
import {
  FILE_TEXT_READER,
  type FileTextReader,
} from '../../../core/ports/file-text-reader.port.js';
import {
  LETTER_CHAT_READER,
  type LetterChatReader,
} from '../../correspondence/ports/letter-chat-reader.port.js';
import { TASK_CHAT_READER, type TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import type {
  SearchScanCursor,
  SearchScanPage,
  SearchSourceDocument,
  SearchSourceProvider,
} from '../../../core/ports/search-source.port.js';

const messageSelect = {
  id: true,
  conversationId: true,
  seq: true,
  authorId: true,
  kind: true,
  text: true,
  textFormat: true,
  threadRootId: true,
  createdAt: true,
  editedAt: true,
  deletedAt: true,
  obliterated: true,
  conversation: {
    select: { type: true, letterId: true, taskId: true },
  },
  attachments: {
    select: { fileId: true, name: true, kind: true, mime: true, transcriptText: true },
  },
} as const;

type MessageRow = Prisma.MessageGetPayload<{ select: typeof messageSelect }>;

/**
 * Провайдер источника «сообщение» (#952, #1250): текст + расшифровка голосовых +
 * имена вложений + краткая выдержка OCR/PDF вложений (`FILE_TEXT_READER`, I3/I6).
 * `attachmentFileIds` хранит id PDF/DOCX/изображений для постраничной ноги `file_text_pages`.
 *
 * Удалённое/обелитерированное сообщение — tombstone; сообщение без текста и
 * без имён файлов (стикер) в проекции не живёт — нечего находить.
 */
@Injectable()
export class MessageSearchSourceProvider implements SearchSourceProvider {
  readonly searchSourceType = 'message' as const;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(FILE_TEXT_READER) private readonly fileTexts?: FileTextReader,
    @Optional() @Inject(LETTER_CHAT_READER) private readonly letterChat?: LetterChatReader,
    @Optional() @Inject(TASK_CHAT_READER) private readonly taskChat?: TaskChatReader,
    @Optional() private readonly fileAccess?: FileAccessRegistry,
  ) {}

  /** Переиндексация сообщений чата, к которым прикреплён файл после завершения OCR (#1250). */
  async loadByFile(fileId: string): Promise<SearchSourceDocument[]> {
    const rows = await this.prisma.message.findMany({
      where: { attachments: { some: { fileId } } },
      select: messageSelect,
    });
    return this.toDocumentsBatch(rows);
  }

  /** Переиндексация сообщений беседы письма при смене флага конфиденциальности (постранично I7, ADR-0050, #1250). */
  async loadByLetter(letterId: string): Promise<SearchSourceDocument[]> {
    return this.loadByConversationWhere({ type: 'letter', letterId });
  }

  /** Переиндексация сообщений беседы задачи при смене конфиденциальности или удалении (постранично I7, ADR-0050, #1251). */
  async loadByTask(taskId: string): Promise<SearchSourceDocument[]> {
    return this.loadByConversationWhere({ type: 'task', taskId });
  }

  /** Курсорно читает сообщения беседы пачками по 500 строк по индексированному `seq ASC` (I7, #1269). */
  private async loadByConversationWhere(
    conversation: { type: 'letter'; letterId: string } | { type: 'task'; taskId: string },
  ): Promise<SearchSourceDocument[]> {
    const PAGE = 500;
    const docs: SearchSourceDocument[] = [];
    let afterSeq: bigint | null = null;
    for (;;) {
      const rows: MessageRow[] = await this.prisma.message.findMany({
        where: afterSeq !== null ? { conversation, seq: { gt: afterSeq } } : { conversation },
        orderBy: { seq: 'asc' },
        take: PAGE,
        select: messageSelect,
      });
      if (rows.length === 0) break;
      docs.push(...(await this.toDocumentsBatch(rows)));
      if (rows.length < PAGE) break;
      afterSeq = rows[rows.length - 1]!.seq;
    }
    return docs;
  }

  async load(ids: string[]): Promise<SearchSourceDocument[]> {
    const uniqueIds = [...new Set(ids)];
    if (uniqueIds.length === 0) return [];
    const rows = await this.prisma.message.findMany({
      where: { id: { in: uniqueIds } },
      select: messageSelect,
    });
    const docs = await this.toDocumentsBatch(rows);
    const foundIds = new Set(rows.map((row) => row.id));
    for (const id of uniqueIds) {
      if (!foundIds.has(id)) {
        docs.push({ type: 'message', id, deleted: true, sourceUpdatedAt: new Date() });
      }
    }
    return docs;
  }

  async scan(after: SearchScanCursor | null, limit: number): Promise<SearchScanPage> {
    // Скан по `createdAt` (иммутабельно): правки приходят событиями, а
    // бэкфилл читает актуальный текст строки независимо от порядка.
    const rows = await this.prisma.message.findMany({
      where: after
        ? {
            OR: [
              { createdAt: { gt: after.sourceUpdatedAt } },
              { createdAt: after.sourceUpdatedAt, id: { gt: after.id } },
            ],
          }
        : {},
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: limit,
      select: messageSelect,
    });
    const last = rows[rows.length - 1];
    return {
      rows: await this.toDocumentsBatch(rows),
      next: rows.length === limit && last ? { sourceUpdatedAt: last.createdAt, id: last.id } : null,
    };
  }

  /** Батчево загружает статус конфиденциальности писем/задач и выдержки OCR вложений (без N+1). */
  private async toDocumentsBatch(rows: readonly MessageRow[]): Promise<SearchSourceDocument[]> {
    const letterIdSet = new Set<string>();
    const taskIdSet = new Set<string>();
    for (const row of rows) {
      if (row.conversation?.type === 'letter' && row.conversation.letterId) {
        letterIdSet.add(row.conversation.letterId);
      } else if (row.conversation?.type === 'task' && row.conversation.taskId) {
        taskIdSet.add(row.conversation.taskId);
      }
    }
    const letterIds = [...letterIdSet];
    const taskIds = [...taskIdSet];
    // ADR-0050 fail-closed (#1269): если порт проверки конфиденциальности отсутствует при наличии
    // ссылок на письма/задачи, считаем их конфиденциальными, а не открытыми.
    const [confidentialLetters, deletedLetters, confidentialTasks, deletedTasks] =
      await Promise.all([
        letterIds.length === 0
          ? new Set<string>()
          : this.letterChat
            ? this.letterChat.textDeniedLetterIds(letterIds)
            : new Set(letterIds),
        this.letterChat?.deletedLetterIds && letterIds.length > 0
          ? this.letterChat.deletedLetterIds(letterIds)
          : new Set<string>(),
        taskIds.length === 0
          ? new Set<string>()
          : this.taskChat?.confidentialTaskIds
            ? this.taskChat.confidentialTaskIds(taskIds)
            : new Set(taskIds),
        this.taskChat?.deletedTaskIds && taskIds.length > 0
          ? this.taskChat.deletedTaskIds(taskIds)
          : new Set<string>(),
      ]);

    const ocrFileIds = [
      ...new Set(
        rows
          .filter((row) => {
            if (row.deletedAt !== null || row.obliterated) return false;
            if (isFailClosedConversation(row.conversation)) return false;
            const lid = row.conversation?.type === 'letter' ? row.conversation.letterId : null;
            if (lid && (confidentialLetters.has(lid) || deletedLetters.has(lid))) return false;
            const tid = row.conversation?.type === 'task' ? row.conversation.taskId : null;
            if (tid && (confidentialTasks.has(tid) || deletedTasks.has(tid))) return false;
            return true;
          })
          .flatMap((row) => collectOcrAttachmentFileIds(row.attachments)),
      ),
    ];
    // ADR-0050 fail-closed (#1264, #1269): отсекаем файлы, запрещённые хотя бы в одном конфиденциальном
    // контексте; при отсутствующем `fileAccess` запрещаем OCR-выдержки всех вложений fail-closed.
    const deniedFileIds =
      ocrFileIds.length === 0
        ? new Set<string>()
        : this.fileAccess
          ? await this.fileAccess.filterTextDenied(ocrFileIds)
          : new Set(ocrFileIds);
    const allowedOcrFileIds =
      deniedFileIds.size > 0 ? ocrFileIds.filter((id) => !deniedFileIds.has(id)) : ocrFileIds;
    const excerptRows =
      this.fileTexts && allowedOcrFileIds.length > 0
        ? await this.fileTexts.excerpts(allowedOcrFileIds, 1_500)
        : [];
    const excerpts = new Map(excerptRows.map((entry) => [entry.fileId, entry.excerpt]));
    const privacy = {
      confidentialLetters,
      deletedLetters,
      confidentialTasks,
      deletedTasks,
      deniedFileIds,
    };
    return rows.flatMap((row) => mapMessageRowToSearchDocuments(row, excerpts, privacy));
  }
}
