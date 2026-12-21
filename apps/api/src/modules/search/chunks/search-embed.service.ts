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
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { syncChatChunksInBoundedTxs } from './chat-episode-embed.helpers.js';
import { buildDocumentChunks, MAX_CHUNKS_PER_SOURCE } from './search-chunker.js';
import {
  SearchChunkProjectionLagError,
  SearchChunksRepository,
  type SearchChunkUpsertItem,
} from './search-chunks.repository.js';
import { diffSourceChunks, isSameSourceSnapshot } from './search-embed.helpers.js';

/** Итог обработки одного источника в конвейере векторизации `search_chunks`. */
export interface ProcessSourceEmbedResult {
  status: 'updated' | 'unchanged' | 'deleted' | 'disabled';
  embedded: number;
  skipped: number;
  deleted: number;
  /** Признак оставшейся работы (fair-бюджет, лаг проекции или append-only TOCTOU, #1278). */
  hasMore?: boolean;
}

/** Максимальное число автоматических перезапусков при конкурентном изменении документа во время расчёта векторов. */
const MAX_TOCTOU_RETRIES = 1;
/** Интерактивный таймаут эмбеддинга запроса RAG Базы знаний (`searchKbChunks`, мс, #1264). */
const KB_SEMANTIC_EMBED_TIMEOUT_MS = 5_000;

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
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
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
    // Удалённый, отсутствующий, конфиденциальный или исключённый из ИИ документ (ADR-0050) — сносим все чанки.
    if (!doc || 'deleted' in doc || doc.confidential || doc.aiExcluded) {
      return this.purgeRemovedOrConfidentialSource(sourceType, sourceId, doc);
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
    if (prepared.length >= MAX_CHUNKS_PER_SOURCE) {
      this.logger.warn(
        { sourceType, sourceId, cap: MAX_CHUNKS_PER_SOURCE, attachments: attachments.length },
        'Достигнут потолок чанков MAX_CHUNKS_PER_SOURCE — хвост источника обрезан',
      );
    }
    // Для сообщений чата текст векторизуется эпизодами (`ChatEpisodeEmbedService`),
    // поэтому `processSource('message', ...)` синхронизирует строго чанки вложений (`file_id IS NOT NULL`, #1269).
    const existing = await this.chunksRepo.findSignaturesBySource(sourceType, sourceId, {
      attachmentsOnly: sourceType === 'message',
    });

    const activeModel = this.embeddings.modelName();
    const { toEmbed, deleteIds, skipped } = diffSourceChunks(prepared, existing, activeModel);

    if (toEmbed.length === 0 && deleteIds.length === 0) {
      return { status: 'unchanged', embedded: 0, skipped, deleted: 0 };
    }

    // При TOCTOU-повторе переиспользуем уже посчитанные векторы и дедуплицируем одинаковые `contentSha256` (#1264, #1269).
    const uniqueBySha = new Map<string, (typeof toEmbed)[number]>();
    for (const chunk of toEmbed) {
      if (!vectorCache.has(chunk.contentSha256) && !uniqueBySha.has(chunk.contentSha256)) {
        uniqueBySha.set(chunk.contentSha256, chunk);
      }
    }
    const uncached = [...uniqueBySha.values()];
    if (uncached.length > 0) {
      const computed = await this.embeddings.embedDocuments(
        uncached.map((chunk) => chunk.embeddingInput),
        signal,
      );
      if (computed.length !== uncached.length) {
        throw new Error(
          `Embedding provider returned ${computed.length} vectors for ${uncached.length} inputs`,
        );
      }
      for (let i = 0; i < uncached.length; i++) {
        vectorCache.set(uncached[i]!.contentSha256, computed[i]!);
      }
    }
    if (signal?.aborted) {
      throw new Error(`Search embed aborted for ${sourceType}:${sourceId}`);
    }

    // Защита от TOCTOU (ADR-0050): пока шёл расчёт эмбеддингов, источник мог стать
    // конфиденциальным, исключённым из ИИ, удалиться или потерять текст вложения — перепроверяем ДО записи.
    if (toEmbed.length > 0) {
      const fresh = (await provider.load([sourceId]))[0];
      if (!fresh || 'deleted' in fresh || fresh.confidential || fresh.aiExcluded) {
        return this.purgeRemovedOrConfidentialSource(sourceType, sourceId, fresh);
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
      // Перепроверка живых страниц вложений после GPU (W11-05, #1709):
      // если за время расчёта эмбеддингов сработал `TEXT_PURGED` или удаление файла, не пишем чанки этого файла.
      const embeddedFileIds = [
        ...new Set(toEmbed.map((chunk) => chunk.fileId).filter((id): id is string => id !== null)),
      ];
      if (embeddedFileIds.length > 0 && this.fileTexts?.readyPages) {
        const freshAttachments = await this.fileTexts.readyPages(embeddedFileIds);
        const readyIds = new Set(
          freshAttachments.filter((a) => a.pages.length > 0).map((a) => a.fileId),
        );
        const missingFileIds = embeddedFileIds.filter((id) => !readyIds.has(id));
        if (missingFileIds.length > 0) {
          await this.chunksRepo.deleteByFileIds(missingFileIds);
          if (attempt < MAX_TOCTOU_RETRIES) {
            return this.processSource(sourceType, sourceId, signal, attempt + 1, vectorCache);
          }
          return { status: 'deleted', embedded: 0, skipped, deleted: missingFileIds.length };
        }
      }
    }

    const upserts: SearchChunkUpsertItem[] = toEmbed.map((chunk) => ({
      ...chunk,
      embeddingModel: activeModel,
      embedding: vectorCache.get(chunk.contentSha256)!,
    }));

    const syncRes = await syncChatChunksInBoundedTxs(this.chunksRepo, upserts, deleteIds, signal);
    if (syncRes.skippedConfidential > 0) {
      // При `skippedConfidential > 0` транзакция `syncSourceChunks` откатилась (`deleteIds` не удалялись дважды).
      return this.purgeRemovedOrConfidentialSource(sourceType, sourceId, {
        confidential: true,
        conversationId: doc.conversationId,
      });
    }
    if ((syncRes.skippedStaleAttachments ?? 0) > 0) {
      // Расхождение `attachment_file_ids` у НЕконфиденциального источника (отвязка, TEXT_PURGED одного файла
      // или лаг outbox): НЕ сносим беседу/документ целиком — перепроверяем источник и делаем чистый ретрай (#1269).
      const freshAfterConflict = (await provider.load([sourceId]))[0];
      if (
        !freshAfterConflict ||
        'deleted' in freshAfterConflict ||
        freshAfterConflict.confidential ||
        freshAfterConflict.aiExcluded
      ) {
        return this.purgeRemovedOrConfidentialSource(sourceType, sourceId, freshAfterConflict);
      }
      const freshFiles = new Set(freshAfterConflict.attachmentFileIds ?? []);
      const hasRemovedFile = upserts.some((c) => c.fileId !== null && !freshFiles.has(c.fileId));
      if (hasRemovedFile) {
        await this.chunksRepo.deleteStaleAttachmentChunks(sourceType, sourceId, [...freshFiles]);
        if (attempt < MAX_TOCTOU_RETRIES) {
          return this.processSource(sourceType, sourceId, signal, attempt + 1, vectorCache);
        }
      }
      throw new SearchChunkProjectionLagError(
        `Attachment list out of sync in search_documents for ${sourceType}:${sourceId}`,
      );
    }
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

  /** Сносит чанки удалённого, конфиденциального или ИИ-исключённого источника (ADR-0050). */
  private async purgeRemovedOrConfidentialSource(
    sourceType: SearchSourceType,
    sourceId: string,
    doc:
      | { confidential?: boolean; aiExcluded?: boolean; conversationId?: string | null }
      | { deleted: true }
      | undefined,
  ): Promise<ProcessSourceEmbedResult> {
    let deleted = await this.chunksRepo.deleteBySource(sourceType, sourceId);
    if (sourceType === 'message') {
      if (
        doc &&
        !('deleted' in doc) &&
        (doc.confidential || doc.aiExcluded) &&
        doc.conversationId
      ) {
        deleted += await this.chunksRepo.deleteByConversation(doc.conversationId);
      } else {
        deleted += await this.chunksRepo.deleteMessageTextByMessageIds([sourceId]);
      }
    }
    return { status: 'deleted', embedded: 0, skipped: 0, deleted };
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
    const [queryVector, secretProjectIds] = await Promise.all([
      this.embeddings.embedQuery(query, effectiveSignal),
      this.projects?.allSecretProjectIds
        ? this.projects.allSecretProjectIds()
        : Promise.resolve<string[]>([]),
    ]);
    return this.chunksRepo.searchKbChunksByVector({
      queryVector,
      spaceIds: input.readableSpaceIds,
      ...(secretProjectIds.length > 0 ? { secretProjectIds } : {}),
      embeddingModel: this.embeddings.modelName(),
      limit: input.limit,
    });
  }
}
