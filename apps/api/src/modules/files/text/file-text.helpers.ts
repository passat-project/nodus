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
import { FILE_TEXT_LIMITS, FileTextError } from './file-text.extractors.js';
import { normalizeOcrText, stripControlChars } from './file-text.normalize.js';

/** Вырезает C0-управляющие символы (включая NUL `\u0000` и маркеры сниппета `\u0001`/`\u0002`). */
export function sanitizePageText(text: string): string {
  return stripControlChars(text);
}

/** Преобразует результат OCR изображения в ответ контракта (с лимитом `maxChars`) и записи `file_text_pages`. */
export function buildImageOcrData(
  file: FileObjectRow,
  result: OcrResult,
): {
  response: FileTextResponse;
  pageInputs: UpsertFileTextPageInput[];
  ocrStatus: FileTextOcrStatus;
} {
  const pages: FileTextPage[] = [];
  const scannedPages: number[] = [];
  let chars = 0;
  let truncated = false;
  for (const p of result.pages) {
    if (p.error) {
      scannedPages.push(p.page);
      continue;
    }
    const clean = normalizeOcrText(p.text);
    if (clean.trim().length === 0) scannedPages.push(p.page);
    const remaining = FILE_TEXT_LIMITS.maxChars - chars;
    if (remaining <= 0) {
      truncated = true;
      continue;
    }
    const clipped = clean.length > remaining ? clean.slice(0, remaining) : clean;
    if (clipped.length < clean.length) truncated = true;
    chars += clipped.length;
    pages.push({ page: p.page, text: clipped, source: 'ocr', confidence: p.confidence });
  }
  const hasFailed = result.pages.some((p) => Boolean(p.error));
  const ocrStatus: FileTextOcrStatus =
    pages.length === 0 ? 'failed' : hasFailed ? 'partial' : 'ready';
  const totalPages = result.totalPages || pages.length || 1;
  const pageInputs: UpsertFileTextPageInput[] = result.pages.map((p) => ({
    page: p.page,
    text: p.error ? '' : normalizeOcrText(p.text),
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
      truncated,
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

/** Собирает склеенные выдержки текста по `file_id` с обрезкой до `maxCharsPerFile` (#1264). */
export function groupFileTextExcerpts(
  rows: readonly { file_id: string; text: string }[],
  maxCharsPerFile: number,
): { fileId: string; excerpt: string }[] {
  const byFile = new Map<string, string[]>();
  for (const row of rows) {
    const clean = row.text.trim();
    if (!clean) continue;
    const list = byFile.get(row.file_id) ?? [];
    list.push(clean);
    byFile.set(row.file_id, list);
  }
  const result: { fileId: string; excerpt: string }[] = [];
  for (const [fileId, parts] of byFile) {
    const joined = parts.join('\n').slice(0, maxCharsPerFile).trim();
    if (joined.length > 0) result.push({ fileId, excerpt: joined });
  }
  return result;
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
    rawOcr === 'failed' ||
    rawOcr === 'skipped'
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

/** Экранирует спецсимволы `LIKE`/`ILIKE` (`\`, `%`, `_`). */
export function escapeLike(raw: string): string {
  return raw.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/** Вырезает короткий читаемый контекст вокруг найденной подстроки (для ILIKE fallback). */
export function buildSubstringSnippet(text: string, query: string): string {
  const idx = text.toLowerCase().indexOf(query.toLowerCase());
  if (idx < 0) return text.slice(0, 220).trim();
  const start = Math.max(0, idx - 80);
  const end = Math.min(text.length, idx + query.length + 120);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  return `${prefix}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${suffix}`;
}
