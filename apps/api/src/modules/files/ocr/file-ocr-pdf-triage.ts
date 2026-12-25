import type { PinoLogger } from 'nestjs-pino';

import { OcrHttpError } from '../../../core/ocr/http-rapid-ocr.provider.js';
import type { OcrProvider, OcrResult } from '../../../core/ports/ocr-provider.port.js';
import type { FileObjectRow } from '../files.repository.js';
import { FILE_TEXT_LIMITS, FileTextError } from '../text/file-text.config.js';
import { extractAttachmentText } from '../text/file-text.extractors.js';
import type { UpsertFileTextPageInput } from '../text/file-text-pages.repository.js';
import type { ReadyOcrDuplicate } from '../text/file-text-persist.helpers.js';
import { hasPdfHeader } from '../text/file-text.parse.js';
import { magicMatchesImage } from '../text/file-text.triage.js';
import { applyChatImageQualityGate, prefilterChatImage } from './file-ocr-chat-filter.js';
import { classifyPdfPages, cloneDuplicatePages } from './file-ocr.helpers.js';
import { persistOcrPagesTx, type FileOcrPersistDeps } from './file-ocr-persist.js';

/** Потолок знаков нативного разбора PDF в фоновом конвейере (без обрезки 60К). */
const BG_PDF_EXTRACT_MAX_CHARS = 2_000_000;
/** HTTP-статусы `nodus_ocr`, при которых повторные попытки BullMQ бессмысленны (битый/запароленный/слишком большой файл). */
const TERMINAL_OCR_STATUSES = new Set([400, 413, 422]);
/** Коды `FileTextError`, при которых повторные попытки BullMQ бессмысленны (битый файл, ZIP-бомба, неподдерживаемое сжатие DOCX). */
const TERMINAL_FILE_TEXT_CODES = new Set([
  'FILE_TEXT_INVALID',
  'FILE_TEXT_TOO_LARGE',
  'FILE_TEXT_UNSUPPORTED',
]);

/** Результат первичного разбора PDF (нативного или через fallback `pdf-info`). */
export interface PdfTriageResult {
  initialPages: UpsertFileTextPageInput[];
  ocrNeeded: number[];
  totalPages: number;
  /** `true`, если файл стал конфиденциальным во время долгого разбора PDF.js (ADR-0050). */
  aborted?: boolean;
  /** Причина терминальной ошибки формата/клиента — фиксируется `failed` без ретраев BullMQ. */
  terminalError?: string;
}

/**
 * Определяет терминальную ошибку OCR или нативного разбора, при которой повторные попытки
 * BullMQ бессмысленны: `OcrHttpError` со статусом 400/413/422 либо `FileTextError` с кодом
 * `FILE_TEXT_INVALID`, `FILE_TEXT_TOO_LARGE` или `FILE_TEXT_UNSUPPORTED`. Системные 5xx,
 * сетевые сбои и таймауты возвращают `false`.
 */
export function isTerminalOcrError(error: unknown): boolean {
  if (error instanceof OcrHttpError) {
    return TERMINAL_OCR_STATUSES.has(error.status);
  }
  if (error instanceof FileTextError) {
    return TERMINAL_FILE_TEXT_CODES.has(error.code);
  }
  if (typeof error === 'object' && error !== null) {
    if ('status' in error) {
      const status = (error as { status?: unknown }).status;
      if (typeof status === 'number' && TERMINAL_OCR_STATUSES.has(status)) return true;
    }
    if ('code' in error) {
      const code = (error as { code?: unknown }).code;
      if (typeof code === 'string' && TERMINAL_FILE_TEXT_CODES.has(code)) return true;
    }
  }
  return error instanceof Error && /\bHTTP\s+(400|413|422)\b/.test(error.message);
}

/**
 * Извлекает нативный текстовый слой PDF в worker-потоке с расширенным таймаутом (90 с).
 * 1. Проверяет сигнатуру `%PDF-` в первых 1024 байтах (ISO 32000-1) — без неё сразу `terminalError`.
 * 2. Если разбор PDF.js падает по таймауту/OOM/ошибке структуры на тяжёлых сканах (до 84 МБ):
 *    - перепроверяет приватность `abortIfDenied` ДО отправки байтов в `nodus_ocr` (ADR-0050);
 *    - запрашивает число страниц через `OcrProvider.inspectPdfPages` (`pypdfium2`);
 *    - при терминальной 400/413/422 или `totalPages <= 0` возвращает `terminalError` без ретраев;
 *    - при транзиентных 5xx/сетевых ошибках пробрасывает исключение для ретрая BullMQ;
 *    - при успехе направляет страницы `1..cappedPages` в очередь OCR.
 */
export async function triagePdfDocument(deps: {
  file: Pick<FileObjectRow, 'id' | 'version' | 'name'>;
  buffer: Buffer;
  maxPages: number;
  ocr: Pick<OcrProvider, 'isAvailable' | 'inspectPdfPages'>;
  abortIfDenied: (fileId: string) => Promise<boolean>;
  logger: Pick<PinoLogger, 'warn'>;
}): Promise<PdfTriageResult> {
  const { file, buffer, maxPages, ocr, abortIfDenied, logger } = deps;
  if (!hasPdfHeader(buffer)) {
    logger.warn(
      { fileId: file.id, version: file.version },
      'PDF не содержит сигнатуру %PDF- — помечен failed без ретраев',
    );
    return { initialPages: [], ocrNeeded: [], totalPages: 0, terminalError: 'FILE_TEXT_INVALID' };
  }
  try {
    const extracted = await extractAttachmentText(buffer, 'pdf', undefined, {
      maxPages,
      maxChars: BG_PDF_EXTRACT_MAX_CHARS,
      timeoutMs: FILE_TEXT_LIMITS.backgroundTimeoutMs,
    });
    const { initialPages, ocrNeeded } = classifyPdfPages(extracted.pages);
    return {
      initialPages,
      ocrNeeded,
      totalPages: extracted.totalPages ?? initialPages.length,
    };
  } catch (error) {
    if (!ocr.isAvailable() || typeof ocr.inspectPdfPages !== 'function') {
      if (isTerminalOcrError(error)) {
        const reason = error instanceof Error ? error.message : 'FILE_TEXT_INVALID';
        return { initialPages: [], ocrNeeded: [], totalPages: 0, terminalError: reason };
      }
      throw error;
    }
    // Закрывает окно ADR-0050 после 90-с таймаута PDF.js: не отправляем конфиденциальный файл в OCR.
    if (await abortIfDenied(file.id)) {
      return { initialPages: [], ocrNeeded: [], totalPages: 0, aborted: true };
    }
    let totalPages: number;
    try {
      totalPages = await ocr.inspectPdfPages({ buffer, fileName: file.name });
    } catch (inspectError) {
      if (isTerminalOcrError(inspectError)) {
        const reason =
          inspectError instanceof Error ? inspectError.message : 'Unreadable PDF (client error)';
        logger.warn(
          { fileId: file.id, version: file.version, err: inspectError },
          'PDF отклонён сервисом pdf-info как нечитаемый — помечен failed без ретраев',
        );
        return { initialPages: [], ocrNeeded: [], totalPages: 0, terminalError: reason };
      }
      throw inspectError;
    }
    if (totalPages <= 0) {
      const reason = error instanceof Error ? error.message : 'PDF contains 0 pages';
      logger.warn(
        { fileId: file.id, version: file.version, totalPages },
        'PDF не содержит страниц по данным pdf-info — помечен failed без ретраев',
      );
      return { initialPages: [], ocrNeeded: [], totalPages: 0, terminalError: reason };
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
    logger.warn(
      { fileId: file.id, version: file.version, totalPages, cappedPages, err: error },
      'Нативный разбор PDF не удался — все страницы направлены в OCR через pdf-info',
    );
    return { initialPages, ocrNeeded, totalPages };
  }
}

/** Результат нативного разбора DOCX в фоновом конвейере OCR. */
export interface DocxTriageResult {
  pages: UpsertFileTextPageInput[];
  terminalError?: string;
}

/** Извлекает текст DOCX без 60K-обрезки; терминальные ошибки возвращает как `terminalError`. */
export async function triageDocxDocument(deps: {
  file: Pick<FileObjectRow, 'id' | 'version'>;
  buffer: Buffer;
  logger: Pick<PinoLogger, 'warn'>;
}): Promise<DocxTriageResult> {
  try {
    const extracted = await extractAttachmentText(deps.buffer, 'docx', undefined, {
      maxPages: 1,
      maxChars: BG_PDF_EXTRACT_MAX_CHARS,
    });
    return {
      pages: extracted.pages.map((p) => ({
        page: p.page,
        text: p.text,
        source: 'native',
        confidence: null,
        ocrStatus: 'ready',
      })),
    };
  } catch (error) {
    if (isTerminalOcrError(error)) {
      const reason = error instanceof Error ? error.message : 'Unreadable DOCX';
      deps.logger.warn(
        { fileId: deps.file.id, version: deps.file.version, err: error },
        'DOCX отклонён терминальной ошибкой разбора — помечен failed без ретраев',
      );
      return { pages: [], terminalError: reason };
    }
    throw error;
  }
}

/**
 * Проверяет magic bytes растрового файла и (для картинок чата) ступень 1 префильтра OCR.
 * Возвращает `'pass'` для дальнейшей обработки, `'aborted'` при отказе по приватности
 * или `'skip'` с опциональной причиной (файл нужно зафиксировать как `skipped`).
 */
export async function checkImageForOcr(deps: {
  file: Pick<FileObjectRow, 'id' | 'version' | 'name' | 'mime'>;
  buffer: Buffer;
  sourceKind: string;
  abortIfDenied: (fileId: string) => Promise<boolean>;
  logger: Pick<PinoLogger, 'info'>;
}): Promise<'pass' | 'skip' | 'aborted'> {
  if (!magicMatchesImage(deps.buffer)) return 'skip';
  if (deps.sourceKind !== 'chat_image') return 'pass';
  if (await deps.abortIfDenied(deps.file.id)) return 'aborted';
  const pre = await prefilterChatImage(
    deps.buffer,
    deps.file.name,
    deps.file.mime,
    deps.buffer.length,
  );
  if (!pre.pass) {
    deps.logger.info(
      { fileId: deps.file.id, version: deps.file.version, reason: pre.reason },
      'Картинка чата отсечена префильтром OCR',
    );
    return 'skip';
  }
  return 'pass';
}

/** Вызывает OCR для пачки страниц/изображения, классифицируя терминальные ошибки без ретраев. */
export async function recognizeOcrChunk(deps: {
  ocr: Pick<OcrProvider, 'recognizeImage' | 'recognizePdfPages'>;
  file: Pick<FileObjectRow, 'id' | 'version' | 'name' | 'mime'>;
  buffer?: Buffer;
  filePath?: string;
  fileKind: 'pdf' | 'image';
  pages: number[];
  sourceKind: string;
  logger: Pick<PinoLogger, 'warn'>;
}): Promise<{ result: OcrResult } | { terminalError: string }> {
  try {
    const result =
      deps.fileKind === 'image'
        ? await deps.ocr.recognizeImage({
            buffer: deps.buffer!,
            filename: deps.file.name,
            mime: deps.file.mime,
            prefilter: deps.sourceKind === 'chat_image',
          })
        : await deps.ocr.recognizePdfPages({
            ...(deps.filePath ? { filePath: deps.filePath } : { buffer: deps.buffer }),
            filename: deps.file.name,
            pages: deps.pages,
          });
    return { result };
  } catch (error) {
    if (isTerminalOcrError(error)) {
      const reason = error instanceof Error ? error.message : 'Terminal OCR error';
      deps.logger.warn(
        { fileId: deps.file.id, version: deps.file.version, fileKind: deps.fileKind, err: error },
        'Пачка OCR отклонена терминальной ошибкой — помечена failed без ретраев',
      );
      return { terminalError: reason };
    }
    throw error;
  }
}

/** Возвращает первого готового OCR-донора, для которого `isTextDenied(fileId)` равно `false`. */
export async function pickAllowedOcrDonor(
  candidates: readonly ReadyOcrDuplicate[],
  isTextDenied: (fileId: string) => Promise<boolean>,
): Promise<ReadyOcrDuplicate | null> {
  for (const candidate of candidates) {
    if (!(await isTextDenied(candidate.fileId))) return candidate;
  }
  return null;
}

/** Копирует готовый OCR-результат от первого неконфиденциального донора с тем же SHA-256 (ADR-0050). */
export async function tryReuseOcrDuplicate(deps: {
  persistDeps: FileOcrPersistDeps;
  file: FileObjectRow;
  kind: 'pdf' | 'docx' | 'image';
  sha256: string;
  sourceKind: string;
  abortIfDenied: (fileId: string) => Promise<boolean>;
  logger: Pick<PinoLogger, 'info'>;
  logMessage: string;
}): Promise<boolean> {
  const candidates = await deps.persistDeps.pagesRepo.findReadyDuplicatesBySha256(
    deps.sha256,
    deps.file.id,
    deps.kind,
    5,
  );
  const dup = await pickAllowedOcrDonor(candidates, (id) =>
    deps.persistDeps.accessRegistry.isTextDenied(id),
  );
  if (!dup) return false;
  if (await deps.abortIfDenied(deps.file.id)) return true;
  const copied =
    deps.sourceKind === 'chat_image' && deps.kind === 'image'
      ? applyChatImageQualityGate(cloneDuplicatePages(dup.pages))
      : cloneDuplicatePages(dup.pages);
  await persistOcrPagesTx(deps.persistDeps, {
    file: deps.file,
    kind: deps.kind,
    totalPages: dup.totalPages,
    pages: copied,
    contentSha256: deps.sha256,
    emitEvent: copied.some((p) => p.ocrStatus === 'ready'),
  });
  deps.logger.info(
    { fileId: deps.file.id, reusedFrom: dup.fileId, pages: copied.length },
    deps.logMessage,
  );
  return true;
}
