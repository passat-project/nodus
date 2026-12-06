import mammoth from 'mammoth';
import { getDocumentProxy } from 'unpdf';

import { FILE_TEXT_LIMITS, FileTextError } from './file-text.config.js';
import { assertZipBudget } from './file-text.zip.js';

/**
 * Чистый разбор вложения (#922): выполняется В WORKER-ПОТОКЕ
 * (`file-text.worker.ts`), никогда в event loop API — крафтовый PDF/DOCX иначе
 * останавливал бы весь портал (security-ревью 18.11.2026, ADR-0050 п. 7).
 *
 * Инструменты выбраны по состоянию 2026: `unpdf` — сборка PDF.js для Node без
 * нативной сборки (MIT), `mammoth` — стандарт чтения DOCX (BSD-2). Скан без
 * текстового слоя НЕ распознаётся (OCR — отдельная фаза): страница честно
 * помечается как «без текста», агент не выдумывает содержимое.
 *
 * Потолки (ADR-0050): страниц ≤ 100, знаков ≤ 60 000, по странице — элементы и
 * знаки; ZIP-бюджет DOCX проверяет КАЖДУЮ запись фактической распаковкой.
 * Таймаут и обрыв запроса — у runner'а: он уничтожает поток вместе с разбором.
 */

export type AttachmentTextKind = 'pdf' | 'docx';

export interface ExtractedAttachmentText {
  kind: AttachmentTextKind;
  pages: { page: number; text: string }[];
  totalPages: number | null;
  chars: number;
  truncated: boolean;
  scannedPages: number[];
}

const PDF_MAGIC = '%PDF-';
/** Окно поиска заголовка `%PDF-` по спецификации ISO 32000-1 (первые 1024 байта). */
const PDF_HEADER_WINDOW_BYTES = 1024;
const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04] as const;

/** Проверяет наличие сигнатуры `%PDF-` в первых 1024 байтах файла (ISO 32000-1). */
export function hasPdfHeader(buffer: Buffer): boolean {
  const windowLength = Math.min(buffer.length, PDF_HEADER_WINDOW_BYTES);
  return buffer.subarray(0, windowLength).includes(PDF_MAGIC, 0, 'latin1');
}

/** Содержимое соответствует заявленному виду (защита от переименования). */
export function magicMatches(buffer: Buffer, kind: AttachmentTextKind): boolean {
  if (kind === 'pdf') return hasPdfHeader(buffer);
  return ZIP_MAGIC.every((byte, index) => buffer[index] === byte);
}

/** Опциональные потолки разбора (для фонового OCR-конвейера без обрезки на 60К знаках и с расширенным таймаутом). */
export interface ParseAttachmentOptions {
  /** Макс. число разбираемых страниц PDF. */
  maxPages?: number;
  /** Макс. суммарное число символов текста. */
  maxChars?: number;
  /** Переопределение таймаута разбора в worker-потоке (мс); по умолчанию `FILE_TEXT_LIMITS.timeoutMs`. */
  timeoutMs?: number;
}

export async function parseAttachmentText(
  buffer: Buffer,
  kind: AttachmentTextKind,
  options?: ParseAttachmentOptions,
): Promise<ExtractedAttachmentText> {
  if (!magicMatches(buffer, kind)) throw new FileTextError('FILE_TEXT_INVALID');
  return kind === 'pdf' ? extractPdf(buffer, options) : extractDocx(buffer, options);
}

async function extractPdf(
  buffer: Buffer,
  options?: ParseAttachmentOptions,
): Promise<ExtractedAttachmentText> {
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>> | null = null;
  const maxPages = options?.maxPages ?? FILE_TEXT_LIMITS.maxPages;
  const maxChars = options?.maxChars ?? FILE_TEXT_LIMITS.maxChars;
  try {
    // Zero-copy представление поверх буфера воркера: родитель уже передал
    // отдельную отчуждённую копию через `transferList`, поэтому повторно
    // копировать до 84 МБ перед PDF.js не нужно.
    // `isEvalSupported` в PDF.js 6 больше нет: eval в движке отсутствует
    // (удалён в v5 вместе с PostScript-компилятором, Exa/PR #21005) — CVE-2024-4367
    // закрыт версией 4.2.67+, у нас 6.4.299 (security-ревью 18.11.2026).
    const pdfBytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    pdf = await getDocumentProxy(pdfBytes);
    const totalPages = pdf.numPages;
    const limit = Math.min(totalPages, maxPages);
    const pages: { page: number; text: string }[] = [];
    const scannedPages: number[] = [];
    let chars = 0;
    let truncated = totalPages > limit;
    for (let number = 1; number <= limit; number += 1) {
      const page = (await pdf.getPage(number)) as unknown as PdfTextPage;
      let pageText: string;
      try {
        pageText = await pageTextOfPage(page);
      } finally {
        // Освобождаем кэш XObject/шрифтов страницы, чтобы 86 МБ PDF не приводил к OOM 448 МБ воркера.
        page.cleanup?.();
      }
      // «Скан» — страница БЕЗ слоя вообще; страница с парой знаков (штамп,
      // колонтитул) остаётся текстом и не противоречит пометке «не читается».
      if (pageText.length === 0) scannedPages.push(number);
      const remaining = maxChars - chars;
      if (remaining <= 0) {
        truncated = true;
        break;
      }
      const text = pageText.length > remaining ? pageText.slice(0, remaining) : pageText;
      if (text.length < pageText.length) truncated = true;
      chars += text.length;
      pages.push({ page: number, text });
    }
    return { kind: 'pdf', pages, totalPages, chars, truncated, scannedPages };
  } catch (error) {
    if (error instanceof FileTextError) throw error;
    throw new FileTextError('FILE_TEXT_INVALID');
  } finally {
    // PDF.js держит дерево документа в памяти — освобождаем ресурсы документа.
    await pdf?.cleanup?.(true).catch(() => undefined);
  }
}

/** Структурный вид страницы PDF.js: поток текста предпочтителен (см. ниже). */
interface PdfTextPage {
  streamTextContent?: (options?: { includeMarkedContent?: boolean }) => unknown;
  getTextContent?: () => Promise<{ items?: readonly unknown[] }>;
  /** Освобождает внутренний кэш XObject и шрифтов страницы после чтения текста. */
  cleanup?: () => boolean | void;
}

interface TextChunkReader {
  read(): Promise<{ done: boolean; value?: { items?: readonly unknown[] } }>;
  cancel(): Promise<void>;
  releaseLock?(): void;
}

interface TextChunkStream {
  getReader(): TextChunkReader;
}

/**
 * Текст страницы ПОТОКОМ (`streamTextContent`), а не `getTextContent`:
 * последний сначала материализует все элементы страницы в память, и крафтовый
 * PDF даёт всплеск до потолков (security-ревью 18.11.2026). Поток обрывается
 * на первом же превышении элементов/знаков.
 */
async function pageTextOfPage(page: PdfTextPage): Promise<string> {
  if (typeof page.streamTextContent !== 'function') {
    const content = await page.getTextContent?.();
    return normalizePage(pageTextOf(content?.items ?? []));
  }
  const stream = page.streamTextContent({ includeMarkedContent: false }) as TextChunkStream;
  const reader = stream.getReader();
  const parts: string[] = [];
  let length = 0;
  let items = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      for (const item of value?.items ?? []) {
        const piece = itemText(item);
        if (!piece) continue;
        parts.push(piece);
        length += piece.length;
        items += 1;
        if (items >= FILE_TEXT_LIMITS.maxPageItems || length >= FILE_TEXT_LIMITS.maxPageChars) {
          await reader.cancel().catch(() => undefined);
          return normalizePage(parts.join(''));
        }
      }
    }
  } finally {
    try {
      reader.releaseLock?.();
    } catch {
      // поток уже закрыт/отменён
    }
  }
  return normalizePage(parts.join(''));
}

/** Текст страницы с потолками ДО общей склейки: элементы и знаки ограничены. */
function pageTextOf(items: readonly unknown[]): string {
  const parts: string[] = [];
  let length = 0;
  for (const item of items.slice(0, FILE_TEXT_LIMITS.maxPageItems)) {
    const piece = itemText(item);
    if (!piece) continue;
    parts.push(piece);
    length += piece.length;
    if (length >= FILE_TEXT_LIMITS.maxPageChars) break;
  }
  return normalizePage(parts.join(''));
}

/** Один элемент текстового слоя PDF.js: строка + перевод строки на EOL. */
function itemText(item: unknown): string {
  if (!item || typeof item !== 'object' || !('str' in item)) return '';
  const entry = item as { str?: unknown; hasEOL?: unknown };
  return `${typeof entry.str === 'string' ? entry.str : ''}${entry.hasEOL === true ? '\n' : ''}`;
}

function normalizePage(text: string): string {
  return (
    text
      .slice(0, FILE_TEXT_LIMITS.maxPageChars)
      // eslint-disable-next-line no-control-regex -- защита PostgreSQL UTF-8 от \u0000 и поиска от маркеров \u0001/\u0002
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  );
}

async function extractDocx(
  buffer: Buffer,
  options?: ParseAttachmentOptions,
): Promise<ExtractedAttachmentText> {
  const maxChars = options?.maxChars ?? FILE_TEXT_LIMITS.maxChars;
  try {
    assertZipBudget(buffer);
    const { value } = await mammoth.extractRawText({ buffer });
    const norm = value
      // eslint-disable-next-line no-control-regex -- защита PostgreSQL UTF-8 от \u0000 и поиска от C0 (#1264)
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    const text = norm.slice(0, maxChars);
    return {
      kind: 'docx',
      // У DOCX нет страниц: одна запись, в ответе это помечается totalPages=null.
      pages: [{ page: 1, text }],
      totalPages: null,
      chars: text.length,
      truncated: text.length < norm.length,
      scannedPages: [],
    };
  } catch (error) {
    if (error instanceof FileTextError) throw error;
    throw new FileTextError('FILE_TEXT_INVALID');
  }
}
