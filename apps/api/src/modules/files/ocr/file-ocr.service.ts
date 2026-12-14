import { Inject, Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { FileAccessRegistry } from '../../../core/ports/file-access.registry.js';
import { OCR_PROVIDER, type OcrProvider } from '../../../core/ports/ocr-provider.port.js';
import { FilesRepository, type FileObjectRow } from '../files.repository.js';
import { MinioStorageDriver } from '../storage/minio-storage.driver.js';
import { readLimitedBuffer } from '../text/file-text.helpers.js';
import { FileTextPagesRepository } from '../text/file-text-pages.repository.js';
import { detectOcrFileKind } from '../text/file-text.triage.js';
import { FILE_OCR_CONFIG, priorityForSource, type FileOcrConfig } from './file-ocr.config.js';
import { applyChatImageQualityGate } from './file-ocr-chat-filter.js';
import {
  cloneDuplicatePages,
  enqueuePdfOcrChunks,
  mapOcrResultPages,
  readStreamWithSha256,
  skippedSinglePage,
} from './file-ocr.helpers.js';
import {
  checkImageForOcr,
  isTerminalOcrError,
  recognizeOcrChunk,
  triageDocxDocument,
  triagePdfDocument,
} from './file-ocr-pdf-triage.js';
import {
  markOcrJobFailedTx,
  persistImageTriageTx,
  persistOcrPagesTx,
  persistPdfTriageTx,
} from './file-ocr-persist.js';
import {
  FileOcrQueue,
  type FileOcrChunkJobData,
  type FileOcrJobData,
  type FileOcrTriageJobData,
} from './file-ocr.queue.js';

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

    // Ранний дедуп для PDF/DOCX по SHA-256 CAS-блоба ДО скачивания файла из SILO (Р5, #1504).
    // Для изображений оставляем скачивание буфера (нужны magic bytes и prefilterChatImage).
    if (kind !== 'image' && file.blobId) {
      const blobSha256 = await this.files.findBlobSha256(file.blobId);
      if (
        blobSha256 &&
        (await this.tryReuseDuplicate(
          file,
          kind,
          blobSha256,
          job.sourceKind,
          'OCR дедуплицирован по SHA-256 блоба без скачивания из SILO',
        ))
      ) {
        return;
      }
    }

    const stream = await this.driver.get(file.key);
    let buffer: Buffer;
    let sha256: string;
    try {
      ({ buffer, sha256 } = await readStreamWithSha256(stream, this.config.maxFileBytes));
    } catch (error) {
      if (isTerminalOcrError(error)) {
        await this.markFailed(job, error instanceof Error ? error.message : 'File exceeds limit');
        return;
      }
      throw error;
    }

    // Проверка magic bytes для растров ДО дедупа и OCR (#1264) + префильтр картинок чата (#1250).
    if (kind === 'image') {
      const verdict = await checkImageForOcr({
        file,
        buffer,
        sourceKind: job.sourceKind,
        abortIfDenied: (id) => this.abortIfDenied(id),
        logger: this.logger,
      });
      if (verdict === 'aborted') return;
      if (verdict === 'skip') {
        await persistOcrPagesTx(this.persistDeps(), {
          file,
          kind: 'image',
          totalPages: 1,
          pages: skippedSinglePage(),
          contentSha256: sha256,
          emitEvent: false,
        });
        return;
      }
    }

    // Дедупликация по SHA-256: если такой же файл уже распознан, копируем без OCR.
    if (
      await this.tryReuseDuplicate(
        file,
        kind,
        sha256,
        job.sourceKind,
        'OCR дедуплицирован по SHA-256',
      )
    ) {
      return;
    }

    if (kind === 'image') {
      const { aborted, needsOcr } = await persistImageTriageTx(this.persistDeps(), {
        file,
        contentSha256: sha256,
      });
      if (aborted || !needsOcr) return;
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
      const docx = await triageDocxDocument({ file, buffer, logger: this.logger });
      if (docx.terminalError) {
        await this.markFailed(job, docx.terminalError);
        return;
      }
      if (await this.abortIfDenied(file.id)) return;
      await persistOcrPagesTx(this.persistDeps(), {
        file,
        kind: 'docx',
        totalPages: null,
        pages: docx.pages,
        contentSha256: sha256,
        emitEvent: true,
      });
      return;
    }

    // Гибридный PDF: нативный слой в worker_thread (90 с) → при сбое/таймауте fallback через pdf-info → атомарный triage под lockFile.
    const triage = await triagePdfDocument({
      file,
      buffer,
      maxPages: this.config.maxPages,
      ocr: this.ocr,
      abortIfDenied: (fileId) => this.abortIfDenied(fileId),
      logger: this.logger,
    });
    if (triage.aborted) return;
    if (triage.terminalError) {
      await this.markFailed(job, triage.terminalError);
      return;
    }
    if (await this.abortIfDenied(file.id)) return;

    const { aborted, remainingOcrPages } = await persistPdfTriageTx(this.persistDeps(), {
      file,
      initialPages: triage.initialPages,
      ocrNeeded: triage.ocrNeeded,
      totalPages: triage.totalPages,
      contentSha256: sha256,
    });
    if (aborted || remainingOcrPages.length === 0) return;
    await enqueuePdfOcrChunks(this.queue, this.config, {
      fileId: file.id,
      version: file.version,
      sourceKind: job.sourceKind,
      contentSha256: sha256,
      pages: remainingOcrPages,
    });
  }

  /** Обрабатывает одну пачку страниц (PDF или растр) через локальный `OcrProvider`. */
  async processChunk(job: FileOcrChunkJobData): Promise<void> {
    if (!this.ocr.isAvailable()) return;

    const file = await this.loadEligibleFile(job.fileId, job.version);
    if (!file) return;

    const stream = await this.driver.get(file.key);
    // В processChunk SHA-256 уже передан в `job.contentSha256`: читаем без лишнего хэширования.
    let buffer: Buffer;
    try {
      buffer = await readLimitedBuffer(stream, this.config.maxFileBytes);
    } catch (error) {
      if (isTerminalOcrError(error)) {
        await this.markFailed(job, error instanceof Error ? error.message : 'File exceeds limit');
        return;
      }
      throw error;
    }

    const recognizedChunk = await recognizeOcrChunk({
      ocr: this.ocr,
      file,
      buffer,
      fileKind: job.fileKind,
      pages: job.pages,
      sourceKind: job.sourceKind,
      logger: this.logger,
    });
    if ('terminalError' in recognizedChunk) {
      await this.markFailed(job, recognizedChunk.terminalError);
      return;
    }
    const { result } = recognizedChunk;

    const rawRecognized = mapOcrResultPages(job.fileKind, job.pages, result.pages);
    // Ступень 2 для картинок из чатов (#1250): структурный Quality Gate отсекает мусор в `skipped`.
    const recognized =
      job.sourceKind === 'chat_image' && job.fileKind === 'image'
        ? applyChatImageQualityGate(rawRecognized)
        : rawRecognized;
    const totalPages = result.totalPages > 0 ? result.totalPages : null;
    const persisted = await persistOcrPagesTx(this.persistDeps(), {
      file,
      kind: job.fileKind,
      totalPages,
      pages: recognized,
      contentSha256: job.contentSha256,
      emitEvent: true,
    });
    if (!persisted) return;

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

  /** Фиксирует ошибку после исчерпания попыток BullMQ (#1246). */
  async markFailed(job: FileOcrJobData, reason: string): Promise<void> {
    await markOcrJobFailedTx(this.persistDeps(), job, reason);
  }

  /**
   * Копирует готовый OCR-результат от первого неконфиденциального донора с тем же SHA-256
   * и типом `kind`, перепроверяя приватность и донора, и целевого файла (ADR-0050).
   */
  private async tryReuseDuplicate(
    file: FileObjectRow,
    kind: 'pdf' | 'docx' | 'image',
    sha256: string,
    sourceKind: FileOcrTriageJobData['sourceKind'],
    logMessage: string,
  ): Promise<boolean> {
    const candidates = await this.pagesRepo.findReadyDuplicatesBySha256(sha256, file.id, kind, 5);
    let dup = null;
    for (const c of candidates) {
      if (!(await this.accessRegistry.isTextDenied(c.fileId))) {
        dup = c;
        break;
      }
    }
    if (!dup) return false;
    if (await this.abortIfDenied(file.id)) return true;
    const rawCopied = cloneDuplicatePages(dup.pages);
    const copied =
      sourceKind === 'chat_image' && kind === 'image'
        ? applyChatImageQualityGate(rawCopied)
        : rawCopied;
    await persistOcrPagesTx(this.persistDeps(), {
      file,
      kind,
      totalPages: dup.totalPages,
      pages: copied,
      contentSha256: sha256,
      emitEvent: copied.some((p) => p.ocrStatus === 'ready'),
    });
    this.logger.info(
      { fileId: file.id, version: file.version, reusedFrom: dup.fileId, pages: copied.length },
      logMessage,
    );
    return true;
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

  /** Если файл принадлежит конфиденциальному письму или задаче — сносит кэш и возвращает `true`. */
  private async abortIfDenied(fileId: string): Promise<boolean> {
    if (!(await this.accessRegistry.isTextDenied(fileId))) return false;
    await this.pagesRepo.deleteAllByFileIds([fileId]);
    return true;
  }

  private persistDeps() {
    return {
      pagesRepo: this.pagesRepo,
      accessRegistry: this.accessRegistry,
      txRunner: this.txRunner,
      eventBus: this.eventBus,
    };
  }
}
