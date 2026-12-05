import { Inject, Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { ErrorCode, type FileTextResponse } from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { OCR_PROVIDER, type OcrProvider } from '../../../core/ports/ocr-provider.port.js';
import { FilesRepository, type FileObjectRow } from '../files.repository.js';
import { OfficeSessionService } from '../office/office-session.service.js';
import { MinioStorageDriver } from '../storage/minio-storage.driver.js';
import {
  FILE_TEXT_LIMITS,
  FileTextError,
  detectAttachmentKind,
  extractAttachmentText,
} from './file-text.extractors.js';
import {
  abortable,
  buildImageOcrData,
  extractRowToResponse,
  mapExtractError,
  readLimitedBuffer,
} from './file-text.helpers.js';
import { FileTextPagesRepository } from './file-text-pages.repository.js';
import { detectOcrFileKind, magicMatchesImage } from './file-text.triage.js';

/**
 * Текст вложения для ИИ-агента (#922): права → кэш по версии → извлечение.
 *
 * Права — существующий резолвер files (`FileAccessRegistry`): владение,
 * участник беседы, видимое письмо; чужой файл — 404 (существование не
 * раскрываем). Конфиденциальное письмо — 403 `FILE_TEXT_FORBIDDEN` до кэша и
 * парсинга: граница эпика #889 «не читается ни при каком режиме». Текст ходит
 * только через API от имени сотрудника; кэш — данные портала, при смене
 * версии пересчитывается.
 *
 * Нагрузка: кэш не считается, а извлечение ограничено на сотрудника
 * (`requestsPerMinute`) и на процесс (`maxConcurrent`) — авторизованный
 * сотрудник не должен класть портал тяжёлыми документами.
 */
@Injectable()
export class FileTextService {
  /** Параллельные запросы одного файла не парсят документ дважды. */
  private readonly inflight = new Map<string, InflightExtraction>();
  /** Окна запросов извлечения по сотрудникам (без кэша). */
  private readonly hits = new Map<string, number[]>();
  /** Извлечения, реально идущие прямо сейчас (кэш не считается). */
  private running = 0;
  /** Активные извлечения по сотрудникам: один актор не занимает все слоты. */
  private readonly runningByUser = new Map<string, number>();

  constructor(
    private readonly repo: FilesRepository,
    private readonly driver: MinioStorageDriver,
    private readonly office: OfficeSessionService,
    private readonly logger: PinoLogger,
    @Optional() private readonly pagesRepo?: FileTextPagesRepository,
    @Optional() @Inject(OCR_PROVIDER) private readonly ocr?: OcrProvider,
    @Optional() private readonly txRunner?: TransactionRunner,
  ) {
    this.logger.setContext(FileTextService.name);
  }

  async extract(fileId: string, userId: string, signal?: AbortSignal): Promise<FileTextResponse> {
    // 404 для чужих файлов: тот же резолвер, что у просмотра/редактора.
    const { file, textDenied } = await this.office.resolveAccess(fileId, userId);
    // Конфиденциальное письмо: отказ ДО кэша — текст не отдаётся ИИ даже
    // участнику и держателю права просмотра (граница эпика #889).
    if (textDenied) throw this.forbiddenError();
    if (file.scanStatus === 'infected') {
      throw new DomainException(ErrorCode.FILE_QUARANTINED, 'File is quarantined', undefined, 410);
    }
    const cached = await this.repo.findTextExtract(file.id);
    if (cached && cached.version === file.version) return extractRowToResponse(file, cached);
    if (file.size > FILE_TEXT_LIMITS.maxBytes) {
      throw new DomainException(
        ErrorCode.FILE_TEXT_TOO_LARGE,
        'File is too large for text extraction',
        undefined,
        413,
      );
    }
    const key = `${file.id}:${file.version}`;
    const existing = this.inflight.get(key);
    if (existing) return this.joinExtraction(existing, signal);
    this.assertAllowed(userId);
    const controller = new AbortController();
    const entry: InflightExtraction = { controller, waiters: 0, promise: undefined as never };
    entry.promise = this.track(userId, () => this.extractFresh(file, userId, controller.signal))
      .catch((error: unknown) => {
        throw mapExtractError(error);
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, entry);
    return this.joinExtraction(entry, signal);
  }

  /**
   * Ожидание общего извлечения: обрыв СВОЕГО запроса не отменяет разбор,
   * пока его ждёт кто-то ещё; последний ушедший убивает worker (job больше
   * никому не нужен, CPU и память освобождаются сразу).
   */
  private async joinExtraction(
    entry: InflightExtraction,
    signal?: AbortSignal,
  ): Promise<FileTextResponse> {
    entry.waiters += 1;
    try {
      return signal ? await abortable(entry.promise, signal) : await entry.promise;
    } catch (error) {
      throw error instanceof FileTextError ? mapExtractError(error) : error;
    } finally {
      entry.waiters -= 1;
      if (signal?.aborted && entry.waiters === 0) entry.controller.abort();
    }
  }

  /** Частота на сотрудника и параллелизм процесса: 429 RATE_LIMITED. */
  private assertAllowed(userId: string): void {
    if (this.running >= FILE_TEXT_LIMITS.maxConcurrent) {
      throw new DomainException(
        ErrorCode.RATE_LIMITED,
        'Too many concurrent text extractions',
        undefined,
        429,
      );
    }
    // Одно извлечение на сотрудника: иначе он двумя запросами занимает все слоты процесса.
    if ((this.runningByUser.get(userId) ?? 0) >= 1) {
      throw new DomainException(
        ErrorCode.RATE_LIMITED,
        'Another text extraction is already running',
        undefined,
        429,
      );
    }
    const now = Date.now();
    const windowStart = now - 60_000;
    const recent = (this.hits.get(userId) ?? []).filter((at) => at > windowStart);
    if (recent.length >= FILE_TEXT_LIMITS.requestsPerMinute) {
      this.hits.set(userId, recent);
      throw new DomainException(
        ErrorCode.RATE_LIMITED,
        'Too many text extractions per minute',
        undefined,
        429,
      );
    }
    recent.push(now);
    this.hits.set(userId, recent);
    if (this.hits.size > 5_000) {
      for (const [id, window] of this.hits) {
        if (window.every((at) => at <= windowStart)) this.hits.delete(id);
      }
    }
  }

  /** Счётчик активных извлечений: уменьшается в любом исходе. */
  private async track<T>(userId: string, work: () => Promise<T>): Promise<T> {
    this.running += 1;
    this.runningByUser.set(userId, (this.runningByUser.get(userId) ?? 0) + 1);
    try {
      return await work();
    } finally {
      this.running -= 1;
      const left = (this.runningByUser.get(userId) ?? 1) - 1;
      if (left > 0) this.runningByUser.set(userId, left);
      else this.runningByUser.delete(userId);
    }
  }

  private async extractFresh(
    file: FileObjectRow,
    userId: string,
    signal: AbortSignal,
  ): Promise<FileTextResponse> {
    const attachmentKind = detectAttachmentKind(file.name, file.mime);
    const isImage =
      !attachmentKind &&
      Boolean(this.ocr?.isAvailable()) &&
      detectOcrFileKind(file.name, file.mime) === 'image';
    if (!attachmentKind && !isImage) {
      throw new FileTextError('FILE_TEXT_UNSUPPORTED');
    }
    const startedAt = Date.now();
    const buffer = await readLimitedBuffer(
      await this.driver.get(file.key),
      FILE_TEXT_LIMITS.maxBytes,
    );

    if (isImage) {
      return this.extractImageOnDemand(file, userId, buffer, startedAt, signal);
    }

    const extracted = await extractAttachmentText(buffer, attachmentKind!, signal);
    // Перепроверяем конфиденциальность после разбора: письмо могли скрыть во время работы.
    if ((await this.office.resolveAccess(file.id, userId)).textDenied) throw this.forbiddenError();
    const scannedSet = new Set(extracted.scannedPages);
    const nativePages = extracted.pages.map((p) => ({
      page: p.page,
      text: p.text,
      source: 'native' as const,
      confidence: null,
      ocrStatus: scannedSet.has(p.page) ? ('skipped' as const) : ('ready' as const),
    }));
    // Защита от гонки с фоновым OCR (#1264): синхронный разбор не затирает уже готовые
    // или идущие OCR-страницы текущей версии файла.
    if (this.pagesRepo && this.txRunner) {
      await this.txRunner.run(async (tx) => {
        await this.pagesRepo!.lockFile(file.id, tx);
        const existingPages = await this.pagesRepo!.findByFileVersion(file.id, file.version, tx);
        const hasBackgroundOcr = existingPages.some(
          (p) => p.source === 'ocr' && (p.ocrStatus === 'ready' || p.ocrStatus === 'pending'),
        );
        if (hasBackgroundOcr) return;
        await this.pagesRepo!.upsertPages(file.id, file.version, nativePages, tx);
        await this.pagesRepo!.saveExtractSummary(
          {
            fileId: file.id,
            version: file.version,
            kind: extracted.kind,
            pages: extracted.pages,
            totalPages: extracted.totalPages,
            chars: extracted.chars,
            truncated: extracted.truncated,
            scannedPages: extracted.scannedPages,
            ocrStatus: 'none',
          },
          tx,
        );
      });
    } else {
      await this.repo.saveTextExtract({
        fileId: file.id,
        version: file.version,
        kind: extracted.kind,
        pages: extracted.pages,
        totalPages: extracted.totalPages,
        chars: extracted.chars,
        truncated: extracted.truncated,
        scannedPages: extracted.scannedPages,
      });
      if (this.pagesRepo) {
        await this.pagesRepo.upsertPages(file.id, file.version, nativePages);
      }
    }
    this.logger.info(
      {
        fileId: file.id,
        version: file.version,
        kind: extracted.kind,
        pages: extracted.pages.length,
        chars: extracted.chars,
        truncated: extracted.truncated,
        scannedPages: extracted.scannedPages.length,
        durationMs: Date.now() - startedAt,
      },
      'File text extracted',
    );
    return {
      fileId: file.id,
      name: file.name,
      kind: extracted.kind,
      totalPages: extracted.totalPages,
      pagesRead: extracted.pages.length,
      pages: extracted.pages,
      chars: extracted.chars,
      truncated: extracted.truncated,
      scannedPages: extracted.scannedPages,
    };
  }

  /** Распознавание растрового изображения по запросу через локальный OCR (#1246). */
  private async extractImageOnDemand(
    file: FileObjectRow,
    userId: string,
    buffer: Buffer,
    startedAt: number,
    signal: AbortSignal,
  ): Promise<FileTextResponse> {
    if (!this.ocr?.isAvailable()) throw new FileTextError('FILE_TEXT_UNSUPPORTED');
    if (!magicMatchesImage(buffer)) throw new FileTextError('FILE_TEXT_INVALID');
    // Синхронный запрос ограничен 25 с и немедленно отменяется при обрыве клиента (security #1246).
    const requestSignal = AbortSignal.any([
      signal,
      AbortSignal.timeout(FILE_TEXT_LIMITS.timeoutMs),
    ]);
    let result;
    try {
      result = await this.ocr.recognizeImage({
        buffer,
        filename: file.name,
        mime: file.mime,
        signal: requestSignal,
      });
    } catch (error) {
      if (requestSignal.aborted) throw new FileTextError('FILE_TEXT_TIMEOUT');
      throw error;
    }
    if ((await this.office.resolveAccess(file.id, userId)).textDenied) throw this.forbiddenError();
    const { response, pageInputs, ocrStatus } = buildImageOcrData(file, result);
    if (this.pagesRepo) {
      await this.pagesRepo.upsertPages(file.id, file.version, pageInputs);
      await this.pagesRepo.saveExtractSummary({
        fileId: file.id,
        version: file.version,
        kind: 'image',
        pages: response.pages,
        totalPages: response.totalPages,
        chars: response.chars,
        truncated: response.truncated,
        scannedPages: response.scannedPages,
        ocrStatus,
      });
    }
    this.logger.info(
      {
        fileId: file.id,
        version: file.version,
        kind: 'image',
        pages: response.pagesRead,
        chars: response.chars,
        durationMs: Date.now() - startedAt,
      },
      'Image text extracted via OCR',
    );
    return response;
  }

  /** Единая ошибка 403 при отказе в чтении текста конфиденциального письма (ADR-0050). */
  private forbiddenError(): DomainException {
    return new DomainException(
      ErrorCode.FILE_TEXT_FORBIDDEN,
      'Text of confidential attachment is not available to AI',
      undefined,
      403,
    );
  }
}

/** Общее извлечение одного файла и версии: разбор делится между запросами. */
interface InflightExtraction {
  promise: Promise<FileTextResponse>;
  controller: AbortController;
  /** Сколько запросов ещё ждут результат (последний ушедший убивает worker). */
  waiters: number;
}
