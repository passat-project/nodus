import { Inject, Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { FileAccessRegistry } from '../../../core/ports/file-access.registry.js';
import { OCR_PROVIDER, type OcrProvider } from '../../../core/ports/ocr-provider.port.js';
import { FilesRepository, type FileObjectRow } from '../files.repository.js';
import { MinioStorageDriver } from '../storage/minio-storage.driver.js';
import { FileTextPagesRepository } from '../text/file-text-pages.repository.js';
import { detectOcrFileKind } from '../text/file-text.triage.js';
import { FILE_OCR_CONFIG, priorityForSource, type FileOcrConfig } from './file-ocr.config.js';
import { applyChatImageQualityGate } from './file-ocr-chat-filter.js';
import { mapOcrResultPages, readStreamWithSha256, skippedSinglePage } from './file-ocr.helpers.js';
import {
  checkImageForOcr,
  isTerminalOcrError,
  triageDocxDocument,
  triagePdfDocument,
  tryReuseOcrDuplicate,
  type PdfTriageResult,
} from './file-ocr-pdf-triage.js';
import { markOcrJobFailedTx, persistImageTriageTx, persistOcrPagesTx } from './file-ocr-persist.js';
import {
  persistAndEnqueuePdfTriage,
  runChunkRecognitionFromStream,
  runLargePdfTriageFlow,
} from './file-ocr-stream.helpers.js';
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

    if (kind !== 'image' && file.blobId) {
      const sha = await this.files.findBlobSha256(file.blobId);
      if (
        sha &&
        (await this.tryReuseDuplicate(
          file,
          kind,
          sha,
          job.sourceKind,
          'OCR дедуплицирован по SHA-256 блоба',
        ))
      ) {
        return;
      }
    }

    // Крупный PDF (> streamThresholdBytes, 50 МБ): стримим на диск без загрузки в RAM V8 (#1899).
    if (kind === 'pdf' && file.size > this.config.streamThresholdBytes) {
      await runLargePdfTriageFlow({
        file,
        stream: await this.driver.get(file.key),
        maxFileBytes: this.config.maxFileBytes,
        maxPages: this.config.maxPages,
        ocr: this.ocr,
        tryReuseDuplicate: (sha) =>
          this.tryReuseDuplicate(
            file,
            'pdf',
            sha,
            job.sourceKind,
            'OCR крупного PDF дедуплицирован по SHA-256',
          ),
        abortIfDenied: (id) => this.abortIfDenied(id),
        markFailed: (reason) => this.markFailed(job, reason),
        persistAndEnqueue: (triage, sha) =>
          this.persistAndEnqueuePdf(file, job.sourceKind, triage, sha),
        logger: this.logger,
      });
      return;
    }

    // Не-PDF (`image`/`docx`) буферизуются в V8: потолок `maxInMemoryFileBytes` защищает API от OOM (#1899).
    if (kind !== 'pdf' && file.size > this.config.maxInMemoryFileBytes)
      return this.markFailed(job, 'FILE_TEXT_TOO_LARGE');

    const stream = await this.driver.get(file.key);
    let buffer: Buffer;
    let sha256: string;
    try {
      ({ buffer, sha256 } = await readStreamWithSha256(stream, this.config.maxInMemoryFileBytes));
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
    )
      return;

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
        { throwOnError: true },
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
    await this.persistAndEnqueuePdf(file, job.sourceKind, triage, sha256);
  }

  /** Обрабатывает одну пачку страниц (PDF или растр) через локальный `OcrProvider`. */
  async processChunk(job: FileOcrChunkJobData): Promise<void> {
    if (!this.ocr.isAvailable()) return;

    const file = await this.loadEligibleFile(job.fileId, job.version);
    if (!file) return;

    if (job.fileKind !== 'pdf' && file.size > this.config.maxInMemoryFileBytes)
      return this.markFailed(job, 'FILE_TEXT_TOO_LARGE');
    const stream = await this.driver.get(file.key);
    const recognizedChunk = await runChunkRecognitionFromStream({
      stream,
      file,
      fileKind: job.fileKind,
      pages: job.pages,
      sourceKind: job.sourceKind,
      maxFileBytes: this.config.maxFileBytes,
      maxInMemoryFileBytes: this.config.maxInMemoryFileBytes,
      streamThresholdBytes: this.config.streamThresholdBytes,
      ocr: this.ocr,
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

  /** Копирует готовый OCR-результат от первого неконфиденциального донора с тем же SHA-256 (ADR-0050). */
  private tryReuseDuplicate(
    file: FileObjectRow,
    kind: 'pdf' | 'docx' | 'image',
    sha256: string,
    sourceKind: FileOcrTriageJobData['sourceKind'],
    logMessage: string,
  ): Promise<boolean> {
    return tryReuseOcrDuplicate({
      persistDeps: this.persistDeps(),
      file,
      kind,
      sha256,
      sourceKind,
      abortIfDenied: (id) => this.abortIfDenied(id),
      logger: this.logger,
      logMessage,
    });
  }

  /** Проверяет существование, версию, отсутствие derivedFrom, карантин, размер и приватность файла. */
  private async loadEligibleFile(fileId: string, ver?: number): Promise<FileObjectRow | null> {
    const f = await this.files.findById(fileId);
    if (!f || (ver !== undefined && f.version !== ver) || f.derivedFrom != null) return null;
    if (f.scanStatus === 'infected' || f.size <= 0 || f.size > this.config.maxFileBytes)
      return null;
    return (await this.abortIfDenied(f.id)) ? null : f;
  }

  /** Если файл принадлежит конфиденциальному письму или задаче — сносит кэш и возвращает `true`. */
  private async abortIfDenied(fileId: string): Promise<boolean> {
    if (!(await this.accessRegistry.isTextDenied(fileId))) return false;
    await this.pagesRepo.deleteAllByFileIds([fileId]);
    return true;
  }

  /** Сохраняет результаты PDF-triage и ставит оставшиеся страницы скана в очередь OCR. */
  private persistAndEnqueuePdf(
    file: FileObjectRow,
    sourceKind: FileOcrTriageJobData['sourceKind'],
    triage: PdfTriageResult,
    contentSha256: string,
  ): Promise<void> {
    return persistAndEnqueuePdfTriage({
      persistDeps: this.persistDeps(),
      queue: this.queue,
      config: this.config,
      file,
      sourceKind,
      triage,
      contentSha256,
    });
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
