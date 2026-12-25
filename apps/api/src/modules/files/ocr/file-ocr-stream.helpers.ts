import { createHash, randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { lstat, open, readdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/** Строгий префикс временных файлов потокового OCR в `tmpdir()` (#1899). */
export const OCR_API_TEMP_PREFIX = 'nodus-api-ocr-';

import type { PinoLogger } from 'nestjs-pino';

import type { OcrProvider } from '../../../core/ports/ocr-provider.port.js';
import type { FileObjectRow } from '../files.repository.js';
import type { UpsertFileTextPageInput } from '../text/file-text-pages.repository.js';
import { FileTextError } from '../text/file-text.config.js';
import { hasPdfHeader } from '../text/file-text.parse.js';
import { classifyPdfPages, enqueuePdfOcrChunks } from './file-ocr.helpers.js';
import {
  isTerminalOcrError,
  recognizeOcrChunk,
  type PdfTriageResult,
} from './file-ocr-pdf-triage.js';
import { persistPdfTriageTx, type FileOcrPersistDeps } from './file-ocr-persist.js';
import type { FileOcrConfig } from './file-ocr.config.js';
import type { FileOcrQueue } from './file-ocr.queue.js';
import { readLimitedBuffer } from '../text/file-text.helpers.js';
import type { OcrSourceKind } from '@nodus/contracts';

/** Дескриптор временно спуленного файла на диске с идемпотентной очисткой (#1899). */
export interface SpooledOcrFile {
  filePath: string;
  sha256: string;
  size: number;
  cleanup: () => Promise<void>;
}

/**
 * Потоково сохраняет крупный файл из MinIO во временный файл с жёстким лимитом байт
 * и параллельным расчётом SHA-256 — не загружает сотни МБ в кучу V8 (#1899).
 */
export async function spoolStreamToTempFile(
  stream: Readable,
  maxBytes: number,
  ext = '.pdf',
): Promise<SpooledOcrFile> {
  const safeExt = /^[a-z0-9.]{1,10}$/i.test(ext) ? ext : '.bin';
  const filePath = join(
    tmpdir(),
    `${OCR_API_TEMP_PREFIX}${randomBytes(8).toString('hex')}${safeExt}`,
  );
  const hash = createHash('sha256');
  let size = 0;
  let cleaned = false;

  const cleanup = async (): Promise<void> => {
    if (cleaned) return;
    cleaned = true;
    await unlink(filePath).catch(() => undefined);
  };

  const limiter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      size += chunk.length;
      if (size > maxBytes) {
        cb(new FileTextError('FILE_TEXT_TOO_LARGE'));
        return;
      }
      hash.update(chunk);
      cb(null, chunk);
    },
  });

  try {
    await pipeline(stream, limiter, createWriteStream(filePath, { flags: 'wx', mode: 0o600 }));
    return { filePath, sha256: hash.digest('hex'), size, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

/** Читает первые 1024 байта файла на диске и проверяет сигнатуру `%PDF-`. */
async function fileHasPdfHeader(filePath: string): Promise<boolean> {
  const handle = await open(filePath, 'r');
  try {
    const head = Buffer.alloc(1024);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    return hasPdfHeader(head.subarray(0, bytesRead));
  } finally {
    await handle.close();
  }
}

/**
 * Первичный triage крупного PDF (> 50 МБ) без загрузки в RAM Node.js и без PDF.js (#1899):
 * 1. Проверяет `%PDF-` по первым 1024 байтам с диска;
 * 2. Запрашивает нативный текст всех страниц через `nodus_ocr` (`/v1/ocr/pdf-text`, `pypdfium2`);
 * 3. При сбое `extractPdfText` откатывается на `inspectPdfPages` (`pypdfium2`), направляя страницы в OCR.
 */
export async function triageLargePdfFromDisk(deps: {
  file: Pick<FileObjectRow, 'id' | 'version' | 'name'>;
  filePath: string;
  maxPages: number;
  ocr: Pick<OcrProvider, 'isAvailable' | 'extractPdfText' | 'inspectPdfPages'>;
  abortIfDenied: (fileId: string) => Promise<boolean>;
  logger: Pick<PinoLogger, 'warn'>;
}): Promise<PdfTriageResult> {
  const { file, filePath, maxPages, ocr, abortIfDenied, logger } = deps;
  if (!(await fileHasPdfHeader(filePath))) {
    logger.warn(
      { fileId: file.id, version: file.version },
      'Крупный PDF не содержит сигнатуру %PDF- — помечен failed без ретраев',
    );
    return { initialPages: [], ocrNeeded: [], totalPages: 0, terminalError: 'FILE_TEXT_INVALID' };
  }
  if (await abortIfDenied(file.id)) {
    return { initialPages: [], ocrNeeded: [], totalPages: 0, aborted: true };
  }

  if (ocr.isAvailable() && typeof ocr.extractPdfText === 'function') {
    try {
      const extracted = await ocr.extractPdfText({
        filePath,
        fileName: file.name,
        maxPages,
      });
      if (extracted.totalPages <= 0) {
        return {
          initialPages: [],
          ocrNeeded: [],
          totalPages: 0,
          terminalError: 'PDF contains 0 pages',
        };
      }
      const { initialPages, ocrNeeded } = classifyPdfPages(extracted.pages);
      return {
        initialPages,
        ocrNeeded,
        totalPages: extracted.totalPages,
      };
    } catch (error) {
      if (isTerminalOcrError(error)) {
        const reason = error instanceof Error ? error.message : 'FILE_TEXT_INVALID';
        return { initialPages: [], ocrNeeded: [], totalPages: 0, terminalError: reason };
      }
      logger.warn(
        { fileId: file.id, version: file.version, err: error },
        'Извлечение нативного текста крупного PDF через pdf-text не удалось — пробуем pdf-info',
      );
    }
  }

  if (!ocr.isAvailable() || typeof ocr.inspectPdfPages !== 'function') {
    throw new Error('OCR provider unavailable for large PDF triage');
  }
  if (await abortIfDenied(file.id)) {
    return { initialPages: [], ocrNeeded: [], totalPages: 0, aborted: true };
  }
  let totalPages: number;
  try {
    totalPages = await ocr.inspectPdfPages({ filePath, fileName: file.name });
  } catch (inspectError) {
    if (isTerminalOcrError(inspectError)) {
      const reason =
        inspectError instanceof Error ? inspectError.message : 'Unreadable PDF (client error)';
      return { initialPages: [], ocrNeeded: [], totalPages: 0, terminalError: reason };
    }
    throw inspectError;
  }
  if (totalPages <= 0) {
    return {
      initialPages: [],
      ocrNeeded: [],
      totalPages: 0,
      terminalError: 'PDF contains 0 pages',
    };
  }
  const cappedPages = Math.min(totalPages, maxPages);
  const ocrNeeded = Array.from({ length: cappedPages }, (_, index) => index + 1);
  const initialPages: UpsertFileTextPageInput[] = ocrNeeded.map((page) => ({
    page,
    text: '',
    source: 'ocr',
    confidence: null,
    ocrStatus: 'pending',
  }));
  return { initialPages, ocrNeeded, totalPages };
}

/**
 * Полный потоковый сценарий triage крупного PDF (> 50 МБ):
 * скачивание из SILO во временный файл + SHA-256 → дедупликация → `pypdfium2` `/v1/ocr/pdf-text`
 * → сохранение и постановка пачек сканов → гарантированное удаление temp-файла (#1899).
 */
export async function runLargePdfTriageFlow(deps: {
  file: FileObjectRow;
  stream: Readable;
  maxFileBytes: number;
  maxPages: number;
  ocr: Pick<OcrProvider, 'isAvailable' | 'extractPdfText' | 'inspectPdfPages'>;
  tryReuseDuplicate: (sha256: string) => Promise<boolean>;
  abortIfDenied: (fileId: string) => Promise<boolean>;
  markFailed: (reason: string) => Promise<void>;
  persistAndEnqueue: (triage: PdfTriageResult, sha256: string) => Promise<void>;
  logger: Pick<PinoLogger, 'warn'>;
}): Promise<void> {
  let spooled: SpooledOcrFile;
  try {
    spooled = await spoolStreamToTempFile(deps.stream, deps.maxFileBytes, '.pdf');
  } catch (error) {
    if (isTerminalOcrError(error)) {
      await deps.markFailed(error instanceof Error ? error.message : 'File exceeds limit');
      return;
    }
    throw error;
  }
  try {
    if (await deps.tryReuseDuplicate(spooled.sha256)) return;
    const triage = await triageLargePdfFromDisk({
      file: deps.file,
      filePath: spooled.filePath,
      maxPages: deps.maxPages,
      ocr: deps.ocr,
      abortIfDenied: deps.abortIfDenied,
      logger: deps.logger,
    });
    if (triage.aborted) return;
    if (triage.terminalError) {
      await deps.markFailed(triage.terminalError);
      return;
    }
    if (await deps.abortIfDenied(deps.file.id)) return;
    await deps.persistAndEnqueue(triage, spooled.sha256);
  } finally {
    await spooled.cleanup();
  }
}

/**
 * Скачивает исходник для `processChunk` (крупный PDF — во временный файл на диск, остальное — в буфер),
 * передаёт его в `recognizeOcrChunk` и гарантированно удаляет временный файл в `finally` (#1899).
 */
export async function runChunkRecognitionFromStream(deps: {
  stream: Readable;
  file: FileObjectRow;
  fileKind: 'pdf' | 'image';
  pages: number[];
  sourceKind: OcrSourceKind;
  maxFileBytes: number;
  maxInMemoryFileBytes: number;
  streamThresholdBytes: number;
  ocr: OcrProvider;
  logger: Pick<PinoLogger, 'warn'>;
}): Promise<Awaited<ReturnType<typeof recognizeOcrChunk>>> {
  let buffer: Buffer | undefined;
  let spooled: SpooledOcrFile | undefined;
  try {
    if (deps.fileKind === 'pdf' && deps.file.size > deps.streamThresholdBytes) {
      spooled = await spoolStreamToTempFile(deps.stream, deps.maxFileBytes, '.pdf');
    } else {
      buffer = await readLimitedBuffer(deps.stream, deps.maxInMemoryFileBytes);
    }
  } catch (error) {
    if (isTerminalOcrError(error)) {
      return { terminalError: error instanceof Error ? error.message : 'File exceeds limit' };
    }
    throw error;
  }
  try {
    return await recognizeOcrChunk({
      ocr: deps.ocr,
      file: deps.file,
      ...(spooled ? { filePath: spooled.filePath } : { buffer }),
      fileKind: deps.fileKind,
      pages: deps.pages,
      sourceKind: deps.sourceKind,
      logger: deps.logger,
    });
  } finally {
    await spooled?.cleanup();
  }
}

/** Сохраняет результаты PDF-triage и ставит оставшиеся страницы скана в очередь OCR. */
export async function persistAndEnqueuePdfTriage(deps: {
  persistDeps: FileOcrPersistDeps;
  queue: Pick<FileOcrQueue, 'enqueueChunk'>;
  config: FileOcrConfig;
  file: FileObjectRow;
  sourceKind: OcrSourceKind;
  triage: PdfTriageResult;
  contentSha256: string;
}): Promise<void> {
  const { aborted, remainingOcrPages } = await persistPdfTriageTx(deps.persistDeps, {
    file: deps.file,
    initialPages: deps.triage.initialPages,
    ocrNeeded: deps.triage.ocrNeeded,
    totalPages: deps.triage.totalPages,
    contentSha256: deps.contentSha256,
  });
  if (aborted || remainingOcrPages.length === 0) return;
  await enqueuePdfOcrChunks(deps.queue, deps.config, {
    fileId: deps.file.id,
    version: deps.file.version,
    sourceKind: deps.sourceKind,
    contentSha256: deps.contentSha256,
    pages: remainingOcrPages,
  });
}

/**
 * Удаляет осиротевшие временные файлы `nodus-api-ocr-*` в `dir` (по умолчанию `tmpdir()`),
 * оставшиеся после аварийного завершения `nodus_api` (OOM/SIGKILL, #1899).
 * Проверяет `lstat().isFile()`, чтобы никогда не следовать по символическим ссылкам.
 */
export async function cleanupOrphanedOcrTempFiles(
  maxAgeMs = 30 * 60_000,
  dir: string = tmpdir(),
): Promise<number> {
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return 0;
  }
  const cutoff = Date.now() - Math.max(0, maxAgeMs);
  let removed = 0;
  for (const name of entries) {
    if (!name.startsWith(OCR_API_TEMP_PREFIX)) continue;
    const fullPath = join(dir, name);
    try {
      const st = await lstat(fullPath);
      if (!st.isFile()) continue;
      if (maxAgeMs > 0 && st.mtimeMs > cutoff) continue;
      await unlink(fullPath);
      removed += 1;
    } catch {
      // Файл мог быть удалён параллельным потоком или недоступен.
    }
  }
  return removed;
}
