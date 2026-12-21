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
  FILE_OBJECT_READER,
  type FileObjectReader,
} from '../../../core/ports/file-object-reader.port.js';
import {
  FILE_TEXT_READER,
  type FileTextReader,
} from '../../../core/ports/file-text-reader.port.js';
import {
  LETTER_CHAT_READER,
  type LetterChatReader,
} from '../../correspondence/ports/letter-chat-reader.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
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
    select: { type: true, letterId: true, taskId: true, projectId: true },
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
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
    @Optional() @Inject(FILE_OBJECT_READER) private readonly fileObjects?: FileObjectReader,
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
    const docs: SearchSourceDocument[] = [];
    await this.forEachByLetter(letterId, async (batch) => {
      docs.push(...batch);
    });
    return docs;
  }

  /** Потоковый курсорный обход сообщений беседы письма без накопления в RAM (W11-08, #1709). */
  async forEachByLetter(
    letterId: string,
    onBatch: (docs: SearchSourceDocument[]) => Promise<void>,
  ): Promise<void> {
    await this.forEachByConversationWhere({ type: 'letter', letterId }, onBatch);
  }

  /** Переиндексация сообщений беседы задачи при смене конфиденциальности или удалении (постранично I7, ADR-0050, #1251). */
  async loadByTask(taskId: string): Promise<SearchSourceDocument[]> {
    const docs: SearchSourceDocument[] = [];
    await this.forEachByTask(taskId, async (batch) => {
      docs.push(...batch);
    });
    return docs;
  }

  /** Потоковый курсорный обход сообщений беседы задачи без накопления в RAM (W11-08, #1709). */
  async forEachByTask(
    taskId: string,
    onBatch: (docs: SearchSourceDocument[]) => Promise<void>,
  ): Promise<void> {
    await this.forEachByConversationWhere({ type: 'task', taskId }, onBatch);
  }

  /** Переиндексация сообщений всех бесед проекта при смене `visibility` (W11-01, #1709). */
  async loadByProject(projectId: string): Promise<SearchSourceDocument[]> {
    const docs: SearchSourceDocument[] = [];
    await this.forEachByProject(projectId, async (batch) => {
      docs.push(...batch);
    });
    return docs;
  }

  /** Потоковый курсорный обход сообщений всех бесед проекта по индексу `(conversation_id, seq)` (W11-01/W11-08, #1709). */
  async forEachByProject(
    projectId: string,
    onBatch: (docs: SearchSourceDocument[]) => Promise<void>,
  ): Promise<void> {
    const conversations = await this.prisma.conversation.findMany({
      where: { projectId },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    const PAGE = 500;
    for (const { id: conversationId } of conversations) {
      let afterSeq: bigint | null = null;
      for (;;) {
        const rows: MessageRow[] = await this.prisma.message.findMany({
          where: afterSeq !== null ? { conversationId, seq: { gt: afterSeq } } : { conversationId },
          orderBy: { seq: 'asc' },
          take: PAGE,
          select: messageSelect,
        });
        if (rows.length === 0) break;
        await onBatch(await this.toDocumentsBatch(rows));
        if (rows.length < PAGE) break;
        afterSeq = rows[rows.length - 1]!.seq;
      }
    }
  }

  /** Курсорно читает сообщения беседы пачками по 500 строк по индексированному `seq ASC` (I7, #1269, #1709). */
  private async forEachByConversationWhere(
    conversation: { type: 'letter'; letterId: string } | { type: 'task'; taskId: string },
    onBatch: (docs: SearchSourceDocument[]) => Promise<void>,
  ): Promise<void> {
    const PAGE = 500;
    let afterSeq: bigint | null = null;
    for (;;) {
      const rows: MessageRow[] = await this.prisma.message.findMany({
        where: afterSeq !== null ? { conversation, seq: { gt: afterSeq } } : { conversation },
        orderBy: { seq: 'asc' },
        take: PAGE,
        select: messageSelect,
      });
      if (rows.length === 0) break;
      await onBatch(await this.toDocumentsBatch(rows));
      if (rows.length < PAGE) break;
      afterSeq = rows[rows.length - 1]!.seq;
    }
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

  /** Батчево загружает статус конфиденциальности писем/задач/проектов и выдержки OCR живых вложений (без N+1). */
  private async toDocumentsBatch(rows: readonly MessageRow[]): Promise<SearchSourceDocument[]> {
    const letterIdSet = new Set<string>();
    const taskIdSet = new Set<string>();
    const projectIdSet = new Set<string>();
    for (const row of rows) {
      if (row.conversation?.type === 'letter' && row.conversation.letterId) {
        letterIdSet.add(row.conversation.letterId);
      } else if (row.conversation?.type === 'task' && row.conversation.taskId) {
        taskIdSet.add(row.conversation.taskId);
      }
      if (row.conversation?.projectId) {
        projectIdSet.add(row.conversation.projectId);
      }
    }
    const letterIds = [...letterIdSet];
    const taskIds = [...taskIdSet];
    const projectIds = [...projectIdSet];
    // ADR-0050 fail-closed (#1269, #1709): если порт проверки конфиденциальности отсутствует при наличии
    // ссылок на письма/задачи/проекты, считаем их конфиденциальными, а не открытыми.
    const [confidentialLetters, deletedLetters, confidentialTasks, deletedTasks, secretProjects] =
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
        this.resolveSecretProjectsFailClosed(projectIds),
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
            const pid = row.conversation?.projectId ?? null;
            if (pid && secretProjects.has(pid)) return false;
            return true;
          })
          .flatMap((row) => collectOcrAttachmentFileIds(row.attachments)),
      ),
    ];
    // ADR-0050 fail-closed (#1264, #1269, #1709): отсекаем файлы с вето, удалённые и заражённые.
    const [rawDeniedFileIds, fileRefs] = await Promise.all([
      ocrFileIds.length === 0
        ? new Set<string>()
        : this.fileAccess
          ? this.fileAccess.filterTextDenied(ocrFileIds)
          : new Set(ocrFileIds),
      ocrFileIds.length > 0 && this.fileObjects ? this.fileObjects.refs(ocrFileIds) : null,
    ]);
    const deniedFileIds = new Set(rawDeniedFileIds);
    if (fileRefs !== null) {
      const liveClean = new Set(
        fileRefs.filter((file) => file.scanStatus !== 'infected').map((file) => file.id),
      );
      for (const id of ocrFileIds) {
        if (!liveClean.has(id)) deniedFileIds.add(id);
      }
    }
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
      secretProjects,
      deniedFileIds,
    };
    return rows.flatMap((row) => mapMessageRowToSearchDocuments(row, excerpts, privacy));
  }

  /** Определяет секретные/недоступные проекты бесед (fail-closed, ADR-0050, #1709). */
  private async resolveSecretProjectsFailClosed(
    projectIds: readonly string[],
  ): Promise<Set<string>> {
    if (projectIds.length === 0) return new Set();
    if (!this.projects) return new Set(projectIds);
    const states = await this.projects.knowledgeStates(projectIds);
    const secret = new Set<string>();
    for (const id of projectIds) {
      const state = states.get(id);
      if (!state || state.visibility === 'secret') secret.add(id);
    }
    return secret;
  }
}
