import { createHash } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import type { SearchSourceType } from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import {
  AI_SEARCH_TIMEOUTS,
  type AiSearchTimeouts,
} from '../../../core/ports/ai-search-priority-gate.port.js';
import {
  EMBEDDING_PROVIDER,
  type EmbeddingProvider,
} from '../../../core/ports/embedding-provider.port.js';
import {
  FILE_TEXT_READER,
  type FileTextReader,
} from '../../../core/ports/file-text-reader.port.js';
import type {
  KbSemanticChunkHit,
  KbSemanticChunkReader,
  KbSemanticSearchInput,
} from '../../../core/ports/kb-semantic-reader.port.js';
import { SearchSourceRegistry } from '../../../core/ports/search-source.registry.js';
import { buildDocumentChunks, type PreparedSearchChunk } from './search-chunker.js';
import {
  SearchChunksRepository,
  type SearchChunkSignature,
  type SearchChunkUpsertItem,
} from './search-chunks.repository.js';

/** Итог обработки одного источника в конвейере векторизации `search_chunks`. */
export interface ProcessSourceEmbedResult {
  status: 'updated' | 'unchanged' | 'deleted' | 'disabled';
  embedded: number;
  skipped: number;
  deleted: number;
}

/** Максимальное число автоматических перезапусков при конкурентном изменении документа во время расчёта векторов. */
const MAX_TOCTOU_RETRIES = 1;
/** Интерактивный таймаут эмбеддинга запроса RAG Базы знаний (`searchKbChunks`, мс, #1264). */
const KB_SEMANTIC_EMBED_TIMEOUT_MS = 5_000;

/** Составной ключ чанка внутри одного источника `(file_id | root) + chunk_index`. */
function chunkIdentityKey(fileId: string | null, chunkIndex: number): string {
  return `${fileId ?? 'root'}:${chunkIndex}`;
}

/** Вычисляет контрольный отпечаток текстового контента источника (ловит voice transcript / OCR без смены updatedAt, #1264). */
function snapshotContentDigest(doc: {
  title?: string;
  body?: string;
  chunkPrimaryText?: string | null;
  chunkMarkdown?: string | null;
}): string {
  return createHash('sha256')
    .update(doc.title ?? '')
    .update('\0')
    .update(doc.body ?? '')
    .update('\0')
    .update(doc.chunkPrimaryText ?? '')
    .update('\0')
    .update(doc.chunkMarkdown ?? '')
    .digest('hex');
}

/** Проверяет, не изменились ли версия, список вложений или контент источника за время расчёта эмбеддингов (#1264). */
function isSameSourceSnapshot(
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

/**
 * Оркестратор инкрементальной векторизации `search_chunks` и базовый семантический ридер БЗ (#1251).
 *
 * Инварианты:
 * - Конфиденциальные сущности (`confidential === true`) и tombstones немедленно удаляются из
 *   `search_chunks` (ADR-0050), даже если `EmbeddingProvider` выключен;
 * - Пересчитываются ТОЛЬКО новые или изменившиеся чанки (сравнение по `chunk_index`,
 *   `content_sha256` и `embedding_model`), устаревшие удаляются в той же транзакции;
 * - Реализует `KbSemanticChunkReader` для разблокировки инструментов RAG БЗ (#1209).
 */
@Injectable()
export class SearchEmbedService implements KbSemanticChunkReader {
  constructor(
    private readonly registry: SearchSourceRegistry,
    private readonly chunksRepo: SearchChunksRepository,
    @Inject(EMBEDDING_PROVIDER) private readonly embeddings: EmbeddingProvider,
    private readonly logger: PinoLogger,
    @Optional() @Inject(FILE_TEXT_READER) private readonly fileTexts?: FileTextReader,
    @Optional() @Inject(AI_SEARCH_TIMEOUTS) private readonly timeouts?: AiSearchTimeouts,
  ) {
    this.logger.setContext(SearchEmbedService.name);
  }

  isAvailable(): boolean {
    return this.embeddings.isAvailable();
  }

  /** Инкрементально синхронизирует чанки одного источника `(sourceType, sourceId)` с защитой от TOCTOU. */
  async processSource(
    sourceType: SearchSourceType,
    sourceId: string,
    signal?: AbortSignal,
    attempt = 0,
    vectorCache = new Map<string, number[]>(),
  ): Promise<ProcessSourceEmbedResult> {
    const provider = this.registry.get(sourceType);
    if (!provider) {
      return { status: 'deleted', embedded: 0, skipped: 0, deleted: 0 };
    }

    const docs = await provider.load([sourceId]);
    const doc = docs[0];
    // Удалённый, отсутствующий или конфиденциальный документ (ADR-0050) — сносим все чанки.
    if (!doc || 'deleted' in doc || doc.confidential) {
      const deleted = await this.chunksRepo.deleteBySource(sourceType, sourceId);
      return { status: 'deleted', embedded: 0, skipped: 0, deleted };
    }

    if (!this.embeddings.isAvailable()) {
      return { status: 'disabled', embedded: 0, skipped: 0, deleted: 0 };
    }

    const attachmentFileIds = doc.attachmentFileIds ?? [];
    const attachments =
      attachmentFileIds.length > 0 && this.fileTexts?.readyPages
        ? await this.fileTexts.readyPages(attachmentFileIds)
        : [];

    const prepared = buildDocumentChunks(doc, attachments);
    const existing = await this.chunksRepo.findSignaturesBySource(sourceType, sourceId);

    const activeModel = this.embeddings.modelName();
    const { toEmbed, deleteIds, skipped } = diffChunks(prepared, existing, activeModel);

    if (toEmbed.length === 0 && deleteIds.length === 0) {
      return { status: 'unchanged', embedded: 0, skipped, deleted: 0 };
    }

    // При TOCTOU-повторе переиспользуем уже посчитанные векторы с тем же SHA-256 (#1264).
    const uncached = toEmbed.filter((chunk) => !vectorCache.has(chunk.contentSha256));
    if (uncached.length > 0) {
      const computed = await this.embeddings.embedDocuments(
        uncached.map((chunk) => chunk.embeddingInput),
        signal,
      );
      for (let i = 0; i < uncached.length; i++) {
        vectorCache.set(uncached[i]!.contentSha256, computed[i]!);
      }
    }

    // Защита от TOCTOU (ADR-0050): пока шёл расчёт эмбеддингов, источник мог стать
    // конфиденциальным, удалиться или сменить список вложений — перепроверяем строго ДО записи.
    if (toEmbed.length > 0) {
      const fresh = (await provider.load([sourceId]))[0];
      if (!fresh || 'deleted' in fresh || fresh.confidential) {
        const deleted = await this.chunksRepo.deleteBySource(sourceType, sourceId);
        return { status: 'deleted', embedded: 0, skipped: 0, deleted };
      }
      if (!isSameSourceSnapshot(doc, fresh)) {
        if (attempt < MAX_TOCTOU_RETRIES) {
          return this.processSource(sourceType, sourceId, signal, attempt + 1, vectorCache);
        }
        // Не теряем правку молча: бросаем ошибку, чтобы BullMQ повторил задачу с backoff (#1264).
        throw new Error(
          `Concurrent source update during embedding for ${sourceType}:${sourceId} after ${attempt + 1} attempts`,
        );
      }
    }

    const upserts: SearchChunkUpsertItem[] = toEmbed.map((chunk) => ({
      ...chunk,
      embeddingModel: activeModel,
      embedding: vectorCache.get(chunk.contentSha256)!,
    }));

    await this.chunksRepo.syncSourceChunks(upserts, deleteIds);
    this.logger.debug(
      {
        sourceType,
        sourceId,
        embedded: upserts.length,
        skipped,
        deleted: deleteIds.length,
        model: activeModel,
      },
      'Чанки search_chunks синхронизированы',
    );
    return {
      status: 'updated',
      embedded: upserts.length,
      skipped,
      deleted: deleteIds.length,
    };
  }

  /** Базовый семантический поиск чанков БЗ поверх единой `search_chunks` (для #1209). */
  async searchKbChunks(input: KbSemanticSearchInput): Promise<KbSemanticChunkHit[]> {
    const query = input.query.trim();
    if (!query || input.readableSpaceIds.length === 0 || !this.embeddings.isAvailable()) {
      return [];
    }
    const embedTimeoutMs = this.timeouts?.embedQueryTimeoutMs ?? KB_SEMANTIC_EMBED_TIMEOUT_MS;
    const timeoutSignal = AbortSignal.timeout(embedTimeoutMs);
    const effectiveSignal = input.signal
      ? AbortSignal.any([input.signal, timeoutSignal])
      : timeoutSignal;
    const queryVector = await this.embeddings.embedQuery(query, effectiveSignal);
    return this.chunksRepo.searchKbChunksByVector({
      queryVector,
      spaceIds: input.readableSpaceIds,
      embeddingModel: this.embeddings.modelName(),
      limit: input.limit,
    });
  }
}

/** Вычисляет минимальный инкрементальный дифф между целевыми и существующими чанками. */
function diffChunks(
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
