import type { Readable } from 'node:stream';

import {
  ErrorCode,
  type FileTextKind,
  type FileTextOcrStatus,
  type FileTextPage,
  type FileTextResponse,
} from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import type { OcrResult } from '../../../core/ports/ocr-provider.port.js';
import type { FileObjectRow, FileTextExtractRow } from '../files.repository.js';
import type { UpsertFileTextPageInput } from './file-text-pages.repository.js';
import { FileTextError } from './file-text.extractors.js';

/** Преобразует результат OCR изображения в ответ контракта и записи для `file_text_pages`. */
export function buildImageOcrData(
  file: FileObjectRow,
  result: OcrResult,
): {
  response: FileTextResponse;
  pageInputs: UpsertFileTextPageInput[];
  ocrStatus: FileTextOcrStatus;
} {
  const pages: FileTextPage[] = result.pages
    .filter((p) => !p.error)
    .map((p) => ({ page: p.page, text: p.text, source: 'ocr', confidence: p.confidence }));
  const scannedPages = result.pages
    .filter((p) => Boolean(p.error) || p.text.trim().length === 0)
    .map((p) => p.page);
  const chars = pages.reduce((sum, p) => sum + p.text.length, 0);
  const ocrStatus: FileTextOcrStatus = pages.length > 0 ? 'ready' : 'failed';
  const totalPages = result.totalPages || pages.length || 1;
  const pageInputs: UpsertFileTextPageInput[] = result.pages.map((p) => ({
    page: p.page,
    text: p.error ? '' : p.text,
    source: 'ocr',
    confidence: p.error ? null : p.confidence,
    ocrStatus: p.error ? 'failed' : 'ready',
  }));
  return {
    ocrStatus,
    pageInputs,
    response: {
      fileId: file.id,
      name: file.name,
      kind: 'image',
      totalPages,
      pagesRead: pages.length,
      pages,
      chars,
      truncated: false,
      scannedPages,
      ocrStatus,
    },
  };
}

/** HTTP-статус ошибки извлечения по коду контракта. */
const STATUS_BY_CODE: Record<string, number> = {
  FILE_TEXT_TOO_LARGE: 413,
  FILE_TEXT_UNSUPPORTED: 415,
  FILE_TEXT_INVALID: 422,
  FILE_TEXT_TIMEOUT: 504,
  FILE_TEXT_FORBIDDEN: 403,
};

/** Ожидание с обрывом: локальный отказ, разбор продолжается для остальных. */
export function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new FileTextError('FILE_TEXT_TIMEOUT'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(new FileTextError('FILE_TEXT_TIMEOUT'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/** Строка кэша `file_text_extracts` → ответ контракта `FileTextResponse`. */
export function extractRowToResponse(
  file: FileObjectRow,
  row: FileTextExtractRow,
): FileTextResponse {
  const pages = Array.isArray(row.pages)
    ? row.pages.flatMap((entry) => parseCachedPage(entry))
    : [];
  const scannedPages = Array.isArray(row.scannedPages)
    ? row.scannedPages.filter((page): page is number => typeof page === 'number')
    : [];
  const kind: FileTextKind = row.kind === 'docx' || row.kind === 'image' ? row.kind : 'pdf';
  const rawOcr = (row as { ocrStatus?: unknown }).ocrStatus;
  const ocrStatus: FileTextOcrStatus | undefined =
    rawOcr === 'none' ||
    rawOcr === 'pending' ||
    rawOcr === 'partial' ||
    rawOcr === 'ready' ||
    rawOcr === 'failed'
      ? rawOcr
      : undefined;
  return {
    fileId: file.id,
    name: file.name,
    kind,
    totalPages: row.totalPages,
    pagesRead: pages.length,
    pages,
    chars: row.chars,
    truncated: row.truncated,
    scannedPages,
    ...(ocrStatus !== undefined ? { ocrStatus } : {}),
  };
}

/** Парсит один элемент JSONB-массива `pages` (обратная совместимость с записями до #1246). */
function parseCachedPage(entry: unknown): FileTextPage[] {
  if (!entry || typeof entry !== 'object') return [];
  const record = entry as {
    page?: unknown;
    text?: unknown;
    source?: unknown;
    confidence?: unknown;
  };
  if (typeof record.page !== 'number' || typeof record.text !== 'string') return [];
  const source = record.source === 'native' || record.source === 'ocr' ? record.source : undefined;
  const confidence =
    typeof record.confidence === 'number' && Number.isFinite(record.confidence)
      ? record.confidence
      : undefined;
  return [
    {
      page: record.page,
      text: record.text,
      ...(source !== undefined ? { source } : {}),
      ...(confidence !== undefined ? { confidence } : {}),
    },
  ];
}

/** Поток → буфер с жёстким потолком: лишний байт — ошибка, а не память. */
export async function readLimitedBuffer(stream: Readable, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of stream) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      total += buffer.length;
      if (total > maxBytes) throw new FileTextError('FILE_TEXT_TOO_LARGE');
      chunks.push(buffer);
    }
  } finally {
    stream.destroy();
  }
  return Buffer.concat(chunks);
}

/** Ошибка извлечения → доменная ошибка с кодом и HTTP-статусом. */
export function mapExtractError(error: unknown): Error {
  if (error instanceof FileTextError) {
    return new DomainException(
      error.code as ErrorCode,
      `File text extraction failed: ${error.code}`,
      undefined,
      STATUS_BY_CODE[error.code] ?? 422,
    );
  }
  return error instanceof Error ? error : new Error('File text extraction failed');
}
