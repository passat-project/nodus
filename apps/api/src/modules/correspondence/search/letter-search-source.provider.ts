import { Inject, Injectable, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { FileAccessRegistry } from '../../../core/ports/file-access.registry.js';
import {
  FILE_OBJECT_READER,
  type FileObjectReader,
} from '../../../core/ports/file-object-reader.port.js';
import {
  FILE_TEXT_READER,
  type FileTextReader,
} from '../../../core/ports/file-text-reader.port.js';
import type {
  SearchScanCursor,
  SearchScanPage,
  SearchSourceDocument,
  SearchSourceProvider,
} from '../../../core/ports/search-source.port.js';
import {
  extractSearchableAttrsViaModuleRef,
  type SearchableCustomAttrsResult,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';

const letterSelect = {
  id: true,
  regNumber: true,
  subject: true,
  theirNumber: true,
  direction: true,
  systemState: true,
  createdBy: true,
  counterpartyId: true,
  registrarId: true,
  addresseeId: true,
  executorId: true,
  resolverId: true,
  signedById: true,
  projectId: true,
  confidential: true,
  customFields: true,
  registeredAt: true,
  receivedAt: true,
  createdAt: true,
  updatedAt: true,
  deletedAt: true,
  participants: { select: { userId: true } },
  attachments: { select: { fileId: true } },
  attachedRefs: { select: { number: true } },
} as const;

type LetterRow = Prisma.LetterGetPayload<{ select: typeof letterSelect }>;

/**
 * Провайдер источника «письмо» (#952, Р5/Р10): только метаданные — тела
 * письма в БД нет (оно в PDF/сканах, ответ Д3). `title` — номер + тема,
 * `body` — их номер + номера приложенных писем + имена файлов (В3: файл
 * ищется в контексте письма). Корреспондент — отдельная query-time нога по
 * `CounterpartyReader.searchIds`, имя в индексе не денормализуется.
 *
 * «Новые» (незарегистрированные) индексируются тоже — видимость решает
 * `registered` + право канцелярии. Спам (`deletedAt`) — tombstone.
 */
@Injectable()
export class LetterSearchSourceProvider implements SearchSourceProvider {
  readonly searchSourceType = 'letter' as const;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(FILE_OBJECT_READER) private readonly files: FileObjectReader,
    @Optional() @Inject(FILE_TEXT_READER) private readonly fileTexts?: FileTextReader,
    @Optional() private readonly moduleRef?: ModuleRef,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
    @Optional() private readonly fileAccess?: FileAccessRegistry,
  ) {}

  /** Потоково обходит письма проекта `projectId` пачками по 200 (каскад смены `visibility`, W11-01/W11-08). */
  async forEachByProject(
    projectId: string,
    onBatch: (docs: SearchSourceDocument[]) => Promise<void>,
  ): Promise<void> {
    const PAGE = 200;
    let afterId: string | null = null;
    for (;;) {
      const rows: LetterRow[] = await this.prisma.letter.findMany({
        where: afterId ? { projectId, id: { gt: afterId } } : { projectId },
        orderBy: { id: 'asc' },
        take: PAGE,
        select: letterSelect,
      });
      if (rows.length === 0) break;
      await onBatch(await this.toDocuments(rows));
      if (rows.length < PAGE) break;
      afterId = rows[rows.length - 1]!.id;
    }
  }

  /** Возвращает документы всех писем указанного проекта. */
  async loadByProject(projectId: string): Promise<SearchSourceDocument[]> {
    const docs: SearchSourceDocument[] = [];
    await this.forEachByProject(projectId, async (batch) => {
      docs.push(...batch);
    });
    return docs;
  }

  /** Переиндексация писем, к которым прикреплён файл после завершения OCR (#1246). */
  async loadByFile(fileId: string): Promise<SearchSourceDocument[]> {
    const rows = await this.prisma.letter.findMany({
      where: { attachments: { some: { fileId } } },
      select: letterSelect,
    });
    return this.toDocuments(rows);
  }

  async load(ids: string[]): Promise<SearchSourceDocument[]> {
    const uniqueIds = [...new Set(ids)];
    if (uniqueIds.length === 0) return [];
    const rows = await this.prisma.letter.findMany({
      where: { id: { in: uniqueIds } },
      select: letterSelect,
    });
    const docs = await this.toDocuments(rows);
    const foundIds = new Set(rows.map((row) => row.id));
    for (const id of uniqueIds) {
      if (!foundIds.has(id)) {
        docs.push({ type: 'letter', id, deleted: true, sourceUpdatedAt: new Date() });
      }
    }
    return docs;
  }

  async scan(after: SearchScanCursor | null, limit: number): Promise<SearchScanPage> {
    const rows = await this.prisma.letter.findMany({
      where: after
        ? {
            OR: [
              { updatedAt: { gt: after.sourceUpdatedAt } },
              { updatedAt: after.sourceUpdatedAt, id: { gt: after.id } },
            ],
          }
        : {},
      orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
      take: limit,
      select: letterSelect,
    });
    const last = rows[rows.length - 1];
    return {
      rows: await this.toDocuments(rows),
      next: rows.length === limit && last ? { sourceUpdatedAt: last.updatedAt, id: last.id } : null,
    };
  }

  /** Имена, текстовые выжимки живых незапрещённых файлов и безопасные кастомные атрибуты (I3/I6, ADR-0050). */
  private async toDocuments(rows: readonly LetterRow[]): Promise<SearchSourceDocument[]> {
    const fileIds = [...new Set(rows.flatMap((row) => row.attachments.map((a) => a.fileId)))];
    const activeProjectIds = [
      ...new Set(
        rows
          .filter((row) => row.deletedAt === null && row.projectId !== null)
          .map((row) => row.projectId as string),
      ),
    ];
    const secretProjectIds = await this.resolveSecretProjectIds(activeProjectIds);
    // Конфиденциальные письма и письма секретных проектов не индексируют текст вложений at rest (ADR-0050).
    const readableFileIds = [
      ...new Set(
        rows
          .filter(
            (row) =>
              row.deletedAt === null &&
              !row.confidential &&
              !(row.projectId !== null && secretProjectIds.has(row.projectId)),
          )
          .flatMap((row) => row.attachments.map((a) => a.fileId)),
      ),
    ];
    const activeIndices: number[] = [];
    const activeValues: unknown[] = [];
    rows.forEach((row, index) => {
      if (row.deletedAt === null) {
        activeIndices.push(index);
        activeValues.push(row.customFields);
      }
    });
    const [refs, deniedIds, extracted] = await Promise.all([
      this.files.refs(fileIds),
      readableFileIds.length > 0 && this.fileAccess
        ? this.fileAccess.filterTextDenied(readableFileIds)
        : Promise.resolve(new Set<string>()),
      extractSearchableAttrsViaModuleRef(this.moduleRef, activeValues),
    ]);
    // Отсекаем удалённые (`refs` возвращает только `deletedAt IS NULL`), заражённые и запрещённые файлы (W11-05).
    const liveCleanIds = new Set(
      refs.filter((file) => file.scanStatus !== 'infected').map((file) => file.id),
    );
    const allowedAttachmentIds = new Set(
      readableFileIds.filter((id) => !deniedIds.has(id) && liveCleanIds.has(id)),
    );
    const allowedList = [...allowedAttachmentIds];
    const excerptRows =
      this.fileTexts && allowedList.length > 0
        ? await this.fileTexts.excerpts(allowedList, 1_500)
        : [];
    const names = new Map<string, string>(refs.map((file) => [file.id, file.name]));
    const excerpts = new Map<string, string>(excerptRows.map((e) => [e.fileId, e.excerpt]));
    const attrsByIndex = new Map(activeIndices.map((rowIdx, i) => [rowIdx, extracted[i]!]));
    return rows.map((row, index) =>
      this.toDocument(
        row,
        names,
        excerpts,
        allowedAttachmentIds,
        secretProjectIds,
        attrsByIndex.get(index),
      ),
    );
  }

  /** Определяет секретные/недоступные проекты среди привязанных к письмам (fail-closed при отсутствии порта). */
  private async resolveSecretProjectIds(projectIds: readonly string[]): Promise<Set<string>> {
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

  private toDocument(
    row: LetterRow,
    names: ReadonlyMap<string, string>,
    excerpts: ReadonlyMap<string, string>,
    allowedAttachmentIds: ReadonlySet<string>,
    secretProjectIds: ReadonlySet<string>,
    extractedAttrs?: SearchableCustomAttrsResult,
  ): SearchSourceDocument {
    if (row.deletedAt !== null) {
      return { type: 'letter', id: row.id, deleted: true, sourceUpdatedAt: row.deletedAt };
    }
    const isSecretProject = row.projectId !== null && secretProjectIds.has(row.projectId);
    const isAiExcluded = row.confidential || isSecretProject;
    const fileNames = row.attachments
      .map((attachment) => names.get(attachment.fileId))
      .filter((name): name is string => Boolean(name));
    const linkedFileIds = [...new Set(row.attachments.map((a) => a.fileId))];
    const attachmentFileIds = isAiExcluded
      ? []
      : row.attachments.map((a) => a.fileId).filter((fileId) => allowedAttachmentIds.has(fileId));
    const attachmentTexts = attachmentFileIds
      .map((fileId) => excerpts.get(fileId))
      .filter((text): text is string => Boolean(text));
    const metadataBody = [
      row.theirNumber,
      ...row.attachedRefs.map((ref) => ref.number),
      ...fileNames,
    ]
      .filter((part): part is string => Boolean(part))
      .join(' · ');
    // Новое входящее до регистрации видит только канцелярия: authorId и
    // participantIds пусты. Незарегистрированное исходящее видят автор,
    // участники (согласующие/подписанты/обсуждение), подписавший и канцелярия.
    const isUnregisteredIncoming = row.direction === 'incoming' && row.registeredAt === null;
    const isOutgoing = row.direction === 'outgoing';
    // В `body` (вес B) держим метаданные письма и имена файлов, а OCR-выдержки —
    // в `keywords` (вес C), чтобы заголовок/метаданные не тонули под длинным PDF (#1833).
    const keywords = [
      isOutgoing ? 'исходящее' : 'входящее',
      extractedAttrs?.keywords,
      ...attachmentTexts,
    ]
      .filter(Boolean)
      .join(' ');
    return {
      type: 'letter',
      id: row.id,
      title: [row.regNumber, row.subject].filter(Boolean).join(' '),
      body: metadataBody,
      // Для чанкера `search_chunks` (#1251) передаём метаданные без OCR-выдержек:
      // страницы вложений векторизуются отдельно по `file_id` без дублирования.
      chunkPrimaryText: metadataBody,
      keywords,
      projectId: row.projectId,
      conversationId: null,
      counterpartyId: row.counterpartyId,
      authorId: isUnregisteredIncoming ? null : isOutgoing ? row.createdBy : row.registrarId,
      participantIds: isUnregisteredIncoming
        ? []
        : [
            ...new Set(
              [
                ...(isOutgoing ? [row.createdBy, row.signedById] : []),
                row.addresseeId,
                row.registrarId,
                // Круг резолюции (#463): исполнитель и расписавший видят письмо
                // так же, как участники; участники — любых ролей, без дублей.
                row.executorId,
                row.resolverId,
                ...row.participants.map((p) => p.userId),
              ].filter((id): id is string => Boolean(id)),
            ),
          ],
      attachmentFileIds,
      linkedFileIds,
      // Не перегружаем `confidential` секретным проектом, чтобы не скрыть обычное письмо в `mode=instant`;
      // от ИИ, векторов и реранкера защищает `aiExcluded` (W11-01, #1709).
      confidential: row.confidential,
      aiExcluded: isAiExcluded,
      registered: row.registeredAt !== null,
      aclKind: 'letter',
      payload: {
        regNumber: row.regNumber,
        counterpartyId: row.counterpartyId,
        direction: row.direction,
        draft: isOutgoing && row.systemState === 'backlog',
        awaitingRegistration:
          isOutgoing &&
          row.registeredAt === null &&
          row.systemState !== 'backlog' &&
          row.signedById !== null,
        ...(extractedAttrs && extractedAttrs.attrs.length > 0
          ? { attrs: extractedAttrs.attrs }
          : {}),
      },
      sourceCreatedAt: row.receivedAt,
      sourceUpdatedAt: row.updatedAt,
    };
  }
}
