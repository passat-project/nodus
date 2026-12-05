import { Inject, Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { FILE_EVENTS } from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { FileAccessRegistry } from '../../../core/ports/file-access.registry.js';
import { OCR_PROVIDER, type OcrProvider } from '../../../core/ports/ocr-provider.port.js';
import { FilesRepository, type FileObjectRow } from '../files.repository.js';
import { MinioStorageDriver } from '../storage/minio-storage.driver.js';
import { extractAttachmentText } from '../text/file-text.extractors.js';
import {
  FileTextPagesRepository,
  type UpsertFileTextPageInput,
} from '../text/file-text-pages.repository.js';
import { detectOcrFileKind, magicMatchesImage } from '../text/file-text.triage.js';
import { FILE_OCR_CONFIG, priorityForSource, type FileOcrConfig } from './file-ocr.config.js';
import { applyChatImageQualityGate, prefilterChatImage } from './file-ocr-chat-filter.js';
import {
  buildExtractSummaryFromPages,
  classifyPdfPages,
  cloneDuplicatePages,
  mapOcrResultPages,
  readStreamWithSha256,
  splitOcrChunks,
} from './file-ocr.helpers.js';
import {
  FileOcrQueue,
  type FileOcrChunkJobData,
  type FileOcrJobData,
  type FileOcrTriageJobData,
} from './file-ocr.queue.js';

/** Потолок знаков нативного разбора PDF/DOCX в фоновом конвейере (без обрезки 60К). */
const BG_EXTRACT_MAX_CHARS = 2_000_000;

/**
 * Сервис фонового OCR и гибридного извлечения текста вложений (#1246).
 *
 * Два этапа в BullMQ `file-ocr`:
 * 1. `processTriage`: проверка приватности (ADR-0050) → загрузка с лимитом + SHA-256 →
 *    дедупликация по SHA-256 → нативный разбор PDF/DOCX → постраничный `triagePageText` →
 *    Fast-Track стр. 1–2 с приоритетом сущности + чанки хвоста с низким приоритетом.
 * 2. `processChunk`: вызов `OcrProvider` для пачки страниц → перепроверка приватности →
 *    сохранение в `file_text_pages` + `file_text_extracts` + событие `file.text_extracted`.
 */
@Injectable()
export class FileOcrService {
  constructor(
    @Inject(FILE_OCR_CONFIG) private readonly config: FileOcrConfig,
    @Inject(OCR_PROVIDER) private readonly ocr: OcrProvider,
    private readonly files: FilesRepository,
    private readonly pagesRepo: FileTextPagesRepository,
    private readonly driver: MinioStorageDriver,
    private readonly accessRegistry: FileAccessRegistry,
    private readonly queue: FileOcrQueue,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(FileOcrService.name);
  }

  /** Обрабатывает первичный triage файла и при необходимости ставит пачки OCR. */
  async processTriage(job: FileOcrTriageJobData): Promise<void> {
    if (!this.ocr.isAvailable()) return;

    const file = await this.loadEligibleFile(job.fileId, job.version);
    if (!file) return;

    const kind = detectOcrFileKind(file.name, file.mime);
    if (!kind) return;

    const stream = await this.driver.get(file.key);
    const { buffer, sha256 } = await readStreamWithSha256(stream, this.config.maxFileBytes);

    // Ступень 1 для картинок из чатов (#1250): отсекаем мелкие/GIF/полоски ДО дедупа и OCR.
    if (kind === 'image' && job.sourceKind === 'chat_image') {
      if (!magicMatchesImage(buffer) || (await this.abortIfDenied(file.id))) return;
      const pre = await prefilterChatImage(buffer, file.name, file.mime, buffer.length);
      if (!pre.pass) {
        const skipped: UpsertFileTextPageInput[] = [
          { page: 1, text: '', source: 'ocr', confidence: null, ocrStatus: 'skipped' },
        ];
        await this.persistPages(file, 'image', 1, skipped, sha256, false);
        this.logger.info(
          { fileId: file.id, version: file.version, reason: pre.reason },
          'Картинка чата отсечена префильтром OCR',
        );
        return;
      }
    }

    // Дедупликация по SHA-256: если такой же файл уже распознан, копируем без OCR.
    const dup = await this.pagesRepo.findReadyDuplicateBySha256(sha256, file.id);
    if (dup) {
      if (await this.abortIfDenied(file.id)) return;
      const rawCopied = cloneDuplicatePages(dup.pages);
      const copied =
        job.sourceKind === 'chat_image' && kind === 'image'
          ? applyChatImageQualityGate(rawCopied)
          : rawCopied;
      const hasReady = copied.some((p) => p.ocrStatus === 'ready');
      await this.persistPages(file, kind, dup.totalPages, copied, sha256, hasReady);
      this.logger.info(
        { fileId: file.id, version: file.version, reusedFrom: dup.fileId, pages: copied.length },
        'OCR дедуплицирован по SHA-256',
      );
      return;
    }

    if (kind === 'image') {
      if (!magicMatchesImage(buffer) || (await this.abortIfDenied(file.id))) return;
      const pending: UpsertFileTextPageInput[] = [
        { page: 1, text: '', source: 'ocr', confidence: null, ocrStatus: 'pending' },
      ];
      await this.persistPages(file, 'image', 1, pending, sha256, false);
      await this.queue.enqueueChunk(
        {
          fileId: file.id,
          version: file.version,
          fileKind: 'image',
          pages: [1],
          sourceKind: job.sourceKind,
          contentSha256: sha256,
        },
        priorityForSource(this.config, job.sourceKind),
      );
      return;
    }

    if (kind === 'docx') {
      const extracted = await extractAttachmentText(buffer, 'docx', undefined, {
        maxPages: 1,
        maxChars: BG_EXTRACT_MAX_CHARS,
      });
      if (await this.abortIfDenied(file.id)) return;
      const docxPages: UpsertFileTextPageInput[] = extracted.pages.map((p) => ({
        page: p.page,
        text: p.text,
        source: 'native',
        confidence: null,
        ocrStatus: 'ready',
      }));
      await this.persistPages(file, 'docx', null, docxPages, sha256, true);
      return;
    }

    // Гибридный PDF: нативный слой в worker_thread → постраничный triage → Fast-Track + хвост.
    const extracted = await extractAttachmentText(buffer, 'pdf', undefined, {
      maxPages: this.config.maxPages,
      maxChars: BG_EXTRACT_MAX_CHARS,
    });
    if (await this.abortIfDenied(file.id)) return;

    const { initialPages, ocrNeeded } = classifyPdfPages(extracted.pages);
    const totalPages = extracted.totalPages ?? initialPages.length;
    if (ocrNeeded.length === 0) {
      await this.persistPages(file, 'pdf', totalPages, initialPages, sha256, true);
      return;
    }

    const hasDigital = initialPages.some((p) => p.ocrStatus === 'ready');
    await this.persistPages(file, 'pdf', totalPages, initialPages, sha256, hasDigital);

    const plan = splitOcrChunks(ocrNeeded, this.config.fastTrackPages, this.config.chunkSize);
    const base = {
      fileId: file.id,
      version: file.version,
      fileKind: 'pdf' as const,
      sourceKind: job.sourceKind,
      contentSha256: sha256,
    };
    if (plan.fastTrack.length > 0) {
      await this.queue.enqueueChunk(
        { ...base, pages: plan.fastTrack },
        priorityForSource(this.config, job.sourceKind),
      );
    }
    for (const chunk of plan.tailChunks) {
      await this.queue.enqueueChunk({ ...base, pages: chunk }, this.config.priorities.tail);
    }
  }

  /** Обрабатывает одну пачку страниц (PDF или растр) через локальный `OcrProvider`. */
  async processChunk(job: FileOcrChunkJobData): Promise<void> {
    if (!this.ocr.isAvailable()) return;

    const file = await this.loadEligibleFile(job.fileId, job.version);
    if (!file) return;

    const stream = await this.driver.get(file.key);
    const { buffer } = await readStreamWithSha256(stream, this.config.maxFileBytes);

    const result =
      job.fileKind === 'image'
        ? await this.ocr.recognizeImage({
            buffer,
            filename: file.name,
            mime: file.mime,
            prefilter: job.sourceKind === 'chat_image',
          })
        : await this.ocr.recognizePdfPages({ buffer, filename: file.name, pages: job.pages });

    // Перепроверка приватности ПОСЛЕ долгого OCR: письмо могло стать конфиденциальным.
    if (await this.abortIfDenied(file.id)) return;

    const rawRecognized = mapOcrResultPages(job.fileKind, job.pages, result.pages);
    // Ступень 2 для картинок из чатов (#1250): структурный Quality Gate отсекает мусор в `skipped`.
    const recognized =
      job.sourceKind === 'chat_image' && job.fileKind === 'image'
        ? applyChatImageQualityGate(rawRecognized)
        : rawRecognized;
    const totalPages = result.totalPages > 0 ? result.totalPages : null;
    await this.txRunner.run(async (tx) => {
      await this.pagesRepo.lockFile(file.id, tx);
      await this.pagesRepo.upsertPages(file.id, file.version, recognized, tx);
      const allPages = await this.pagesRepo.findByFileVersion(file.id, file.version, tx);
      const summary = buildExtractSummaryFromPages({
        fileId: file.id,
        version: file.version,
        kind: job.fileKind,
        totalPages: totalPages ?? allPages.length,
        pages: allPages,
        contentSha256: job.contentSha256,
        ocrError: null,
      });
      await this.pagesRepo.saveExtractSummary(summary, tx);
      if (summary.ocrStatus !== 'skipped') {
        await this.emitExtracted(tx, file.id, file.version, job.fileKind, summary, allPages);
      }
    });

    this.logger.info(
      {
        fileId: file.id,
        version: file.version,
        fileKind: job.fileKind,
        pages: recognized.length,
        elapsedMs: result.elapsedMs,
      },
      'Пачка страниц OCR обработана',
    );
  }

  /**
   * Фиксирует ошибку после исчерпания попыток BullMQ (#1246):
   * - для `chunk` переводит в `failed` только страницы упавшей пачки и пересобирает
   *   сводку (остальные готовые страницы сохраняются и не теряются);
   * - для `triage` помечает `file_text_extracts` с фильтром по версии.
   */
  async markFailed(job: FileOcrJobData, reason: string): Promise<void> {
    if (job.kind === 'triage') {
      await this.pagesRepo.markExtractFailed(job.fileId, reason, job.version);
      return;
    }
    await this.txRunner.run(async (tx) => {
      await this.pagesRepo.lockFile(job.fileId, tx);
      await this.pagesRepo.markPagesFailed(job.fileId, job.version, job.pages, tx);
      const allPages = await this.pagesRepo.findByFileVersion(job.fileId, job.version, tx);
      if (allPages.length === 0) {
        await this.pagesRepo.markExtractFailed(job.fileId, reason, job.version);
        return;
      }
      const summary = buildExtractSummaryFromPages({
        fileId: job.fileId,
        version: job.version,
        kind: job.fileKind,
        totalPages: allPages.length,
        pages: allPages,
        contentSha256: job.contentSha256,
        ocrError: reason.slice(0, 300),
      });
      await this.pagesRepo.saveExtractSummary(summary, tx);
      if (allPages.some((p) => p.ocrStatus === 'ready')) {
        await this.emitExtracted(tx, job.fileId, job.version, job.fileKind, summary, allPages);
      }
    });
  }

  /** Проверяет существование, версию, карантин, размер и приватность файла. */
  private async loadEligibleFile(
    fileId: string,
    expectedVersion?: number,
  ): Promise<FileObjectRow | null> {
    const file = await this.files.findById(fileId);
    if (!file || (expectedVersion !== undefined && file.version !== expectedVersion)) return null;
    if (file.scanStatus === 'infected' || file.size <= 0 || file.size > this.config.maxFileBytes)
      return null;
    if (await this.abortIfDenied(file.id)) return null;
    return file;
  }

  /** Если файл принадлежит конфиденциальному письму — сносит кэш и возвращает `true`. */
  private async abortIfDenied(fileId: string): Promise<boolean> {
    if (!(await this.accessRegistry.isTextDenied(fileId))) return false;
    await this.pagesRepo.deleteAllByFileIds([fileId]);
    return true;
  }

  /** Сохраняет страницы, сводку и при `emitEvent=true` публикует `file.text_extracted` (I9). */
  private async persistPages(
    file: FileObjectRow,
    kind: 'pdf' | 'docx' | 'image',
    totalPages: number | null,
    pages: readonly UpsertFileTextPageInput[],
    contentSha256: string,
    emitEvent: boolean,
  ): Promise<void> {
    await this.txRunner.run(async (tx) => {
      await this.pagesRepo.upsertPages(file.id, file.version, pages, tx);
      const summary = buildExtractSummaryFromPages({
        fileId: file.id,
        version: file.version,
        kind,
        totalPages,
        pages: pages.map((p) => ({ ...p })),
        contentSha256,
        ocrError: null,
      });
      await this.pagesRepo.saveExtractSummary(summary, tx);
      if (!emitEvent) return;
      await this.emitExtracted(tx, file.id, file.version, kind, summary, pages);
    });
  }

  /** Публикует доменное событие `file.text_extracted` через outbox (I9). */
  private async emitExtracted(
    tx: Parameters<EventBus['emit']>[0],
    fileId: string,
    version: number,
    kind: 'pdf' | 'docx' | 'image',
    summary: { ocrStatus: string; totalPages: number | null },
    pages: readonly { ocrStatus: string }[],
  ): Promise<void> {
    await this.eventBus.emit(
      tx,
      FILE_EVENTS.TEXT_EXTRACTED,
      {
        fileId,
        version,
        kind,
        ocrStatus: summary.ocrStatus,
        pagesReady: pages.filter((p) => p.ocrStatus === 'ready').length,
        totalPages: summary.totalPages,
      },
      { actorId: null, aggregateType: 'file', aggregateId: fileId },
    );
  }
}
