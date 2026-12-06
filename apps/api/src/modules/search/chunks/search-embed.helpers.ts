import { createHash } from 'node:crypto';

import type { PreparedSearchChunk } from './search-chunker.js';
import type { SearchChunkSignature } from './search-chunks.types.js';

/** Составной ключ чанка внутри одного источника `(file_id | root) + chunk_index`. */
function chunkIdentityKey(fileId: string | null, chunkIndex: number): string {
  return `${fileId ?? 'root'}:${chunkIndex}`;
}

/**
 * Вычисляет контрольный отпечаток текстового контента источника (#1264, #1269):
 * если у источника задан `chunkPrimaryText` (письма/сообщения) или `chunkMarkdown` (БЗ),
 * не включаем `body` с подмешанными OCR-выдержками `excerpts` — исключает ложный TOCTOU-шторм
 * при приходе промежуточных пачек OCR многостраничного PDF.
 */
function snapshotContentDigest(doc: {
  title?: string;
  body?: string;
  chunkPrimaryText?: string | null;
  chunkMarkdown?: string | null;
}): string {
  const effectiveBody =
    doc.chunkPrimaryText !== undefined
      ? (doc.chunkPrimaryText ?? '')
      : doc.chunkMarkdown !== undefined
        ? ''
        : (doc.body ?? '');
  return createHash('sha256')
    .update(doc.title ?? '')
    .update('\0')
    .update(effectiveBody)
    .update('\0')
    .update(doc.chunkMarkdown ?? '')
    .digest('hex');
}

/** Проверяет, не изменились ли версия, список вложений или контент источника за время расчёта эмбеддингов (#1264). */
export function isSameSourceSnapshot(
  prev: {
    sourceUpdatedAt: Date;
    attachmentFileIds?: readonly string[];
    title?: string;
    body?: string;
    chunkPrimaryText?: string | null;
    chunkMarkdown?: string | null;
  },
  next: {
    sourceUpdatedAt: Date;
    attachmentFileIds?: readonly string[];
    title?: string;
    body?: string;
    chunkPrimaryText?: string | null;
    chunkMarkdown?: string | null;
  },
): boolean {
  if (prev.sourceUpdatedAt.getTime() !== next.sourceUpdatedAt.getTime()) return false;
  const prevFiles = [...new Set(prev.attachmentFileIds ?? [])].sort();
  const nextFiles = [...new Set(next.attachmentFileIds ?? [])].sort();
  if (prevFiles.length !== nextFiles.length) return false;
  if (!prevFiles.every((id, idx) => id === nextFiles[idx])) return false;
  return snapshotContentDigest(prev) === snapshotContentDigest(next);
}

/** Вычисляет минимальный инкрементальный дифф между целевыми и существующими чанками. */
export function diffSourceChunks(
  prepared: readonly PreparedSearchChunk[],
  existing: readonly SearchChunkSignature[],
  activeModel: string,
): {
  toEmbed: PreparedSearchChunk[];
  deleteIds: string[];
  skipped: number;
} {
  const existingByKey = new Map<string, SearchChunkSignature>();
  for (const row of existing) {
    existingByKey.set(chunkIdentityKey(row.fileId, row.chunkIndex), row);
  }

  const seenKeys = new Set<string>();
  const toEmbed: PreparedSearchChunk[] = [];
  let skipped = 0;

  for (const chunk of prepared) {
    const key = chunkIdentityKey(chunk.fileId, chunk.chunkIndex);
    seenKeys.add(key);
    const prev = existingByKey.get(key);
    if (prev && prev.contentSha256 === chunk.contentSha256 && prev.embeddingModel === activeModel) {
      skipped += 1;
    } else {
      toEmbed.push(chunk);
    }
  }

  const deleteIds: string[] = [];
  for (const row of existing) {
    if (!seenKeys.has(chunkIdentityKey(row.fileId, row.chunkIndex))) {
      deleteIds.push(row.id);
    }
  }

  return { toEmbed, deleteIds, skipped };
}
