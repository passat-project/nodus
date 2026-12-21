import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';

import { FILE_EVENTS, type FileTextKind, type FileTextOcrStatus } from '@nodus/contracts';

import type { EventBus } from '../../../core/events/event-bus.js';
import type { OcrRecognizedPage } from '../../../core/ports/ocr-provider.port.js';
import type {
  FileTextPageRow,
  SaveFileTextExtractInput,
  UpsertFileTextPageInput,
} from '../text/file-text-pages.repository.js';
import { FileTextError } from '../text/file-text.config.js';
import { triagePageText } from '../text/file-text.triage.js';
import { priorityForSource, type FileOcrConfig, type OcrSourceKind } from './file-ocr.config.js';
import type { FileOcrQueue } from './file-ocr.queue.js';

/** Ставит в очередь Fast-Track и хвостовые пачки страниц PDF (#1246, #1264). */
export async function enqueuePdfOcrChunks(
  queue: Pick<FileOcrQueue, 'enqueueChunk'>,
  config: FileOcrConfig,
  params: {
    fileId: string;
    version: number;
    sourceKind: OcrSourceKind;
    contentSha256: string;
    pages: readonly number[];
  },
): Promise<void> {
  const plan = splitOcrChunks(params.pages, config.fastTrackPages, config.chunkSize);
  const base = {
    fileId: params.fileId,
    version: params.version,
    fileKind: 'pdf' as const,
    sourceKind: params.sourceKind,
    contentSha256: params.contentSha256,
  };
  if (plan.fastTrack.length > 0) {
    await queue.enqueueChunk(
      { ...base, pages: plan.fastTrack },
      priorityForSource(config, params.sourceKind),
      { throwOnError: true },
    );
  }
  for (const chunk of plan.tailChunks) {
    await queue.enqueueChunk({ ...base, pages: chunk }, config.priorities.tail, {
      throwOnError: true,
    });
  }
}

/** Публикует доменное событие `file.text_extracted` через outbox в текущей транзакции (I9). */
export async function emitFileTextExtracted(
  eventBus: Pick<EventBus, 'emit'>,
  tx: Parameters<EventBus['emit']>[0],
  params: {
    fileId: string;
    version: number;
    kind: 'pdf' | 'docx' | 'image';
    summary: { ocrStatus: string; totalPages: number | null };
    pages: readonly { ocrStatus: string }[];
  },
): Promise<void> {
  await eventBus.emit(
    tx,
    FILE_EVENTS.TEXT_EXTRACTED,
    {
      fileId: params.fileId,
      version: params.version,
      kind: params.kind,
      ocrStatus: params.summary.ocrStatus,
      pagesReady: params.pages.filter((p) => p.ocrStatus === 'ready').length,
      totalPages: params.summary.totalPages,
    },
    { actorId: null, aggregateType: 'file', aggregateId: params.fileId },
  );
}

/** Потолок знаков в JSONB-сводке `file_text_extracts.pages` (полный текст лежит в `file_text_pages`). */
export const SUMMARY_JSON_MAX_CHARS = 120_000;

/** Копирует страницы уже распознанного дубликата (SHA-256) в записи для нового файла. */
export function cloneDuplicatePages(pages: readonly FileTextPageRow[]): UpsertFileTextPageInput[] {
  return pages.map((p) => ({
    page: p.page,
    text: p.text,
    source: p.source === 'ocr' ? 'ocr' : 'native',
    confidence: p.confidence,
    ocrStatus: p.ocrStatus === 'ready' ? 'ready' : 'skipped',
  }));
}

/** Запись пропущенной 1-й страницы растрового изображения (префильтр/битые magic bytes, #1264). */
export function skippedSinglePage(): UpsertFileTextPageInput[] {
  return [{ page: 1, text: '', source: 'ocr', confidence: null, ocrStatus: 'skipped' }];
}

/**
 * При повторном triage PDF (`partial`/`failed` из бэкфилла, #1264) сохраняет уже готовые
 * OCR-страницы текущей версии: не перезатирает их обратно в `pending` и ставит в очередь
 * только недостающие/незавершённые страницы.
 */
export function mergePdfTriageWithExisting(
  initialPages: readonly UpsertFileTextPageInput[],
  ocrNeeded: readonly number[],
  existingPages: readonly FileTextPageRow[],
): { pagesToWrite: UpsertFileTextPageInput[]; remainingOcrPages: number[]; hasReady: boolean } {
  const readyPageNums = new Set(
    existingPages.filter((p) => p.ocrStatus === 'ready' && p.source === 'ocr').map((p) => p.page),
  );
  const pagesToWrite = initialPages.filter(
    (p) => !(p.ocrStatus === 'pending' && readyPageNums.has(p.page)),
  );
  const remainingOcrPages = ocrNeeded.filter((pageNum) => !readyPageNums.has(pageNum));
  const hasReady = pagesToWrite.some((p) => p.ocrStatus === 'ready') || readyPageNums.size > 0;
  return { pagesToWrite, remainingOcrPages, hasReady };
}

/** Классифицирует страницы нативного PDF через `triagePageText`: цифровые (`ready`) vs сканы (`pending`). */
export function classifyPdfPages(pages: readonly { page: number; text: string }[]): {
  initialPages: UpsertFileTextPageInput[];
  ocrNeeded: number[];
} {
  const initialPages: UpsertFileTextPageInput[] = [];
  const ocrNeeded: number[] = [];
  for (const page of pages) {
    if (triagePageText(page.text).needsOcr) {
      ocrNeeded.push(page.page);
      initialPages.push({
        page: page.page,
        text: '',
        source: 'ocr',
        confidence: null,
        ocrStatus: 'pending',
      });
    } else {
      initialPages.push({
        page: page.page,
        text: page.text,
        source: 'native',
        confidence: null,
        ocrStatus: 'ready',
      });
    }
  }
  return { initialPages, ocrNeeded };
}

/** Преобразует ответ `OcrProvider` в пачку страниц для `file_text_pages` (недостающие страницы → `failed`, #1264). */
export function mapOcrResultPages(
  _fileKind: 'pdf' | 'image',
  expectedPages: readonly number[],
  resultPages: readonly OcrRecognizedPage[],
): UpsertFileTextPageInput[] {
  const recognized: UpsertFileTextPageInput[] = resultPages.map((p) => {
    if (p.skipped) {
      return { page: p.page, text: '', source: 'ocr', confidence: null, ocrStatus: 'skipped' };
    }
    return {
      page: p.page,
      text: p.error ? '' : p.text,
      source: 'ocr',
      confidence: p.error ? null : p.confidence,
      ocrStatus: p.error ? 'failed' : 'ready',
    };
  });
  const returned = new Set(recognized.map((r) => r.page));
  for (const page of expectedPages) {
    if (!returned.has(page)) {
      recognized.push({ page, text: '', source: 'ocr', confidence: null, ocrStatus: 'failed' });
    }
  }
  return recognized;
}

/** Результат нарезки списка страниц OCR на Fast-Track (стр. 1–2) и пачки хвоста. */
export interface OcrChunkPlan {
  fastTrack: number[];
  tailChunks: number[][];
}

/**
 * Разбивает список страниц, требующих OCR, на Fast-Track (первые `fastTrackPages`,
 * например шапка письма стр. 1–2) и пачки хвоста по `chunkSize` страниц.
 */
export function splitOcrChunks(
  pages: readonly number[],
  fastTrackPages: number,
  chunkSize: number,
): OcrChunkPlan {
  if (pages.length === 0) return { fastTrack: [], tailChunks: [] };
  const sorted = [...new Set(pages)].sort((a, b) => a - b);
  const fastTrack = sorted.slice(0, Math.max(1, fastTrackPages));
  const rest = sorted.slice(fastTrack.length);
  const tailChunks: number[][] = [];
  const step = Math.max(1, chunkSize);
  for (let i = 0; i < rest.length; i += step) {
    tailChunks.push(rest.slice(i, i + step));
  }
  return { fastTrack, tailChunks };
}

/**
 * Потоково читает файл из объектного хранилища с жёстким лимитом размера
 * и одновременно вычисляет SHA-256 (для контентной дедупликации OCR).
 * При превышении `maxBytes` немедленно обрывает поток и бросает терминальную
 * `FileTextError('FILE_TEXT_TOO_LARGE')`, чтобы BullMQ не делал бесполезные ретраи.
 */
export async function readStreamWithSha256(
  stream: Readable,
  maxBytes: number,
): Promise<{ buffer: Buffer; sha256: string }> {
  const hash = createHash('sha256');
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of stream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      total += buf.length;
      if (total > maxBytes) {
        throw new FileTextError('FILE_TEXT_TOO_LARGE');
      }
      hash.update(buf);
      chunks.push(buf);
    }
  } finally {
    stream.destroy();
  }
  return { buffer: Buffer.concat(chunks, total), sha256: hash.digest('hex') };
}

/**
 * Собирает сводную запись `file_text_extracts` из актуального состояния
 * постраничной таблицы `file_text_pages`.
 */
export function buildExtractSummaryFromPages(params: {
  fileId: string;
  version: number;
  kind: FileTextKind;
  totalPages: number | null;
  pages: readonly FileTextPageRow[];
  contentSha256?: string | null;
  ocrError?: string | null;
}): SaveFileTextExtractInput {
  const sorted = [...params.pages].sort((a, b) => a.page - b.page);
  const summaryPages: SaveFileTextExtractInput['pages'] = [];
  const scannedPages: number[] = [];
  let chars = 0;
  let truncated = false;
  let hasOcrPages = false;
  let hasPending = false;
  let hasFailed = false;
  let hasSkipped = false;
  let readyOcrCount = 0;

  for (const row of sorted) {
    const source: 'native' | 'ocr' = row.source === 'ocr' ? 'ocr' : 'native';
    if (source === 'ocr') hasOcrPages = true;
    if (row.ocrStatus === 'pending') {
      hasPending = true;
      scannedPages.push(row.page);
      continue;
    }
    if (row.ocrStatus === 'failed') {
      hasFailed = true;
      scannedPages.push(row.page);
      continue;
    }
    if (row.ocrStatus === 'skipped') {
      hasSkipped = true;
      continue;
    }
    if (source === 'ocr' && row.ocrStatus === 'ready') {
      readyOcrCount += 1;
    }
    const text = row.text ?? '';
    if (text.trim().length === 0) {
      scannedPages.push(row.page);
    }
    const remaining = SUMMARY_JSON_MAX_CHARS - chars;
    if (remaining <= 0) {
      truncated = true;
      continue;
    }
    const clipped = text.length > remaining ? text.slice(0, remaining) : text;
    if (clipped.length < text.length) truncated = true;
    chars += clipped.length;
    summaryPages.push({
      page: row.page,
      text: clipped,
      source,
      ...(row.confidence !== null ? { confidence: row.confidence } : {}),
    });
  }

  let ocrStatus: FileTextOcrStatus;
  if (!hasOcrPages && !hasPending && !hasFailed && !hasSkipped) {
    ocrStatus = 'none';
  } else if (hasPending) {
    ocrStatus = readyOcrCount > 0 || summaryPages.length > 0 ? 'partial' : 'pending';
  } else if (hasFailed) {
    // Частично упавший документ остаётся в `partial` (а не `ready`), чтобы бэкфилл добил failed-страницы (#1264).
    ocrStatus = readyOcrCount > 0 || summaryPages.length > 0 ? 'partial' : 'failed';
  } else if (hasSkipped && readyOcrCount === 0 && summaryPages.length === 0) {
    ocrStatus = 'skipped';
  } else {
    ocrStatus = 'ready';
  }

  return {
    fileId: params.fileId,
    version: params.version,
    kind: params.kind,
    pages: summaryPages,
    totalPages: params.totalPages,
    chars,
    truncated,
    scannedPages,
    ocrStatus,
    ...(params.contentSha256 !== undefined ? { contentSha256: params.contentSha256 } : {}),
    ...(params.ocrError !== undefined ? { ocrError: params.ocrError } : {}),
  };
}
