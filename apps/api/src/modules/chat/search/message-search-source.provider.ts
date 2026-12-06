import { Inject, Injectable, Optional } from '@nestjs/common';
import { detectOcrFileKind, stripMentionTokens, stripRichTextToPlain } from '@nodus/contracts';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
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

/** Максимальный размер текстовой выдержки вложения чата, подмешиваемой в `search_documents.body`. */
const CHAT_ATTACHMENT_EXCERPT_CHARS = 1_500;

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

  /** Переиндексация сообщений беседы письма при смене флага конфиденциальности (ADR-0050, #1250). */
  async loadByLetter(letterId: string): Promise<SearchSourceDocument[]> {
    const rows = await this.prisma.message.findMany({
      where: { conversation: { type: 'letter', letterId } },
      select: messageSelect,
    });
    return this.toDocumentsBatch(rows);
  }

  /** Переиндексация сообщений беседы задачи при смене конфиденциальности или удалении (ADR-0050, #1251). */
  async loadByTask(taskId: string): Promise<SearchSourceDocument[]> {
    const rows = await this.prisma.message.findMany({
      where: { conversation: { type: 'task', taskId } },
      select: messageSelect,
    });
    return this.toDocumentsBatch(rows);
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
    const letterIds = [
      ...new Set(
        rows
          .map((row) => (row.conversation?.type === 'letter' ? row.conversation.letterId : null))
          .filter((id): id is string => typeof id === 'string' && id.length > 0),
      ),
    ];
    const taskIds = [
      ...new Set(
        rows
          .map((row) => (row.conversation?.type === 'task' ? row.conversation.taskId : null))
          .filter((id): id is string => typeof id === 'string' && id.length > 0),
      ),
    ];
    const [confidentialLetters, deletedLetters, confidentialTasks, deletedTasks] =
      await Promise.all([
        this.letterChat && letterIds.length > 0
          ? this.letterChat.textDeniedLetterIds(letterIds)
          : Promise.resolve(new Set<string>()),
        this.letterChat?.deletedLetterIds && letterIds.length > 0
          ? this.letterChat.deletedLetterIds(letterIds)
          : Promise.resolve(new Set<string>()),
        this.taskChat?.confidentialTaskIds && taskIds.length > 0
          ? this.taskChat.confidentialTaskIds(taskIds)
          : Promise.resolve(new Set<string>()),
        this.taskChat?.deletedTaskIds && taskIds.length > 0
          ? this.taskChat.deletedTaskIds(taskIds)
          : Promise.resolve(new Set<string>()),
      ]);

    const ocrFileIds = [
      ...new Set(
        rows
          .filter((row) => {
            if (row.deletedAt !== null || row.obliterated) return false;
            const lid = row.conversation?.type === 'letter' ? row.conversation.letterId : null;
            if (lid && (confidentialLetters.has(lid) || deletedLetters.has(lid))) return false;
            const tid = row.conversation?.type === 'task' ? row.conversation.taskId : null;
            if (tid && (confidentialTasks.has(tid) || deletedTasks.has(tid))) return false;
            return true;
          })
          .flatMap((row) => collectOcrAttachmentFileIds(row.attachments)),
      ),
    ];
    // ADR-0050 (#1264): отсекаем файлы, запрещённые хотя бы в одном конфиденциальном контексте
    // (включая ранее пересланные копии вложений из ставших конфиденциальными писем и задач).
    const deniedFileIds =
      this.fileAccess && ocrFileIds.length > 0
        ? await this.fileAccess.filterTextDenied(ocrFileIds)
        : new Set<string>();
    const allowedOcrFileIds =
      deniedFileIds.size > 0
        ? ocrFileIds.filter((fileId) => !deniedFileIds.has(fileId))
        : ocrFileIds;
    const excerptRows =
      this.fileTexts && allowedOcrFileIds.length > 0
        ? await this.fileTexts.excerpts(allowedOcrFileIds, CHAT_ATTACHMENT_EXCERPT_CHARS)
        : [];
    const excerpts = new Map<string, string>(
      excerptRows.map((entry) => [entry.fileId, entry.excerpt]),
    );
    return rows.flatMap((row) =>
      toDocuments(row, excerpts, {
        confidentialLetters,
        deletedLetters,
        confidentialTasks,
        deletedTasks,
        deniedFileIds,
      }),
    );
  }
}

/** Отбирает `fileId` вложений сообщения, поддерживаемых конвейером OCR (PDF/DOCX/изображения). */
function collectOcrAttachmentFileIds(
  attachments: readonly { fileId?: string | null; name: string; kind?: string; mime?: string }[],
): string[] {
  const result: string[] = [];
  for (const attachment of attachments) {
    if (!attachment.fileId) continue;
    if (
      attachment.kind === 'sticker' ||
      attachment.kind === 'voice' ||
      attachment.kind === 'video'
    ) {
      continue;
    }
    if (!detectOcrFileKind(attachment.name, attachment.mime ?? '')) continue;
    if (!result.includes(attachment.fileId)) result.push(attachment.fileId);
  }
  return result;
}

/** Множества статусов родительских писем/задач для разделения tombstones и ADR-0050 (#1264). */
interface ParentPrivacySets {
  confidentialLetters: ReadonlySet<string>;
  deletedLetters: ReadonlySet<string>;
  confidentialTasks: ReadonlySet<string>;
  deletedTasks: ReadonlySet<string>;
  deniedFileIds: ReadonlySet<string>;
}

function toDocuments(
  row: MessageRow,
  excerpts: ReadonlyMap<string, string>,
  parents: ParentPrivacySets,
): SearchSourceDocument[] {
  if (row.deletedAt !== null || row.obliterated) {
    const at = row.deletedAt ?? row.editedAt ?? row.createdAt;
    return [{ type: 'message', id: row.id, deleted: true, sourceUpdatedAt: at }];
  }
  const letterId = row.conversation?.type === 'letter' ? row.conversation.letterId : null;
  const taskId = row.conversation?.type === 'task' ? row.conversation.taskId : null;
  // Сообщения удалённых писем и задач полностью выводятся из индекса (tombstone, #1264).
  const isParentDeleted =
    (letterId !== null && parents.deletedLetters.has(letterId)) ||
    (taskId !== null && parents.deletedTasks.has(taskId));
  if (isParentDeleted) {
    return [
      {
        type: 'message',
        id: row.id,
        deleted: true,
        sourceUpdatedAt: row.editedAt ?? row.createdAt,
      },
    ];
  }
  const isConfidential =
    (letterId !== null && parents.confidentialLetters.has(letterId)) ||
    (taskId !== null && parents.confidentialTasks.has(taskId));
  // ADR-0050: для сообщений чата конфиденциального письма/задачи и файлов под запретом
  // (в т.ч. ранее пересланных копий) OCR-текст и `attachmentFileIds` полностью исключаются.
  const attachmentFileIds = isConfidential
    ? []
    : collectOcrAttachmentFileIds(row.attachments).filter(
        (fileId) => !parents.deniedFileIds.has(fileId),
      );
  const transcripts = row.attachments
    .map((attachment) => attachment.transcriptText)
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0);
  const attachmentTexts = attachmentFileIds
    .map((fileId) => excerpts.get(fileId))
    .filter((value): value is string => Boolean(value));
  // Очищаем разметку и токены упоминаний перед записью в FTS/векторный индекс (#720):
  // в сниппетах и эмбеддингах должен жить читаемый текст без `**` и `{c:red}`.
  const cleanMessageText =
    row.textFormat === 'markdown' ? stripRichTextToPlain(row.text) : stripMentionTokens(row.text);
  const primaryText = [cleanMessageText, ...transcripts].filter(Boolean).join('\n');
  const body = [
    cleanMessageText,
    ...transcripts,
    ...row.attachments.map((attachment) => attachment.name),
    ...attachmentTexts,
  ]
    .filter(Boolean)
    .join('\n');
  if (body.trim() === '') {
    // Нечего индексировать (стикер/системный блок) — заодно снимает строку,
    // если текст был отредактирован в пустоту.
    return [
      {
        type: 'message',
        id: row.id,
        deleted: true,
        sourceUpdatedAt: row.editedAt ?? row.createdAt,
      },
    ];
  }
  return [
    {
      type: 'message',
      id: row.id,
      title: '',
      body,
      keywords: '',
      projectId: null,
      conversationId: row.conversationId,
      counterpartyId: null,
      authorId: row.authorId,
      participantIds: [],
      attachmentFileIds,
      chunkPrimaryText: primaryText,
      confidential: isConfidential,
      registered: true,
      aclKind: 'conversation',
      payload: {
        conversationId: row.conversationId,
        seq: Number(row.seq),
        threadRootId: row.threadRootId,
        primaryTextLen: primaryText.trim().length,
        ...(transcripts.length > 0 ? { hasVoiceTranscript: true } : {}),
      },
      sourceCreatedAt: row.createdAt,
      sourceUpdatedAt: row.editedAt ?? row.createdAt,
    },
  ];
}
