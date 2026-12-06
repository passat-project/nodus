import { Inject, Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';

import {
  EMBEDDING_PROVIDER,
  type EmbeddingProvider,
} from '../../../core/ports/embedding-provider.port.js';
import {
  CHAT_EPISODE_READER,
  type ChatEpisodeReader,
  type ChatEpisodeScopeSnapshot,
} from '../../chat/chat-episode-reader.port.js';
import { runConversationBackfill } from './chat-episode-backfill.runner.js';
import { buildChatEpisodeChunks, CHAT_EPISODE_GAP_MS } from './chat-episode-chunker.js';
import {
  assertChatEmbedNotAborted,
  collectUncachedChunks,
  diffChatChunks,
  scopeDigest,
  syncChatChunksInBoundedTxs,
  toChunkUpsertItems,
} from './chat-episode-embed.helpers.js';
import { preflightChatEpisodeDocs, selectReusableChatChunks } from './chat-episode-preflight.js';
import type { PreparedSearchChunk } from './search-chunker.js';
import {
  SearchChunkProjectionLagError,
  SearchChunksRepository,
} from './search-chunks.repository.js';
import type { ProcessSourceEmbedResult } from './search-embed.service.js';

/** Максимум автоматических TOCTOU-повторов при конкурентном обновлении беседы без готовых окон. */
const MAX_TOCTOU_RETRIES = 1;
/**
 * Fair-бюджет чанков на один проход `processChatEpisode` (#1278):
 * не позволяет сверхактивному чату монополизировать `concurrency: 1` воркер
 * и гарантированно укладывается в `EMBED_WORKER_LOCK_DURATION_MS` (60 с).
 */
export const MAX_CHAT_EMBED_CHUNKS_PER_PASS = 24;

/**
 * Оркестратор векторной индексации эпизодов и тредов чата (#1269, ADR-0062).
 *
 * Инварианты:
 * - Работает строго с текстовыми чанками сообщений (`file_id IS NULL`), не затрагивая вложения;
 * - Обслуживает чанки напрямую по `(conversation_id, thread_root_id)` без зависимости от `search_documents`;
 * - Конфиденциальные и удалённые беседы (ADR-0050) немедленно очищаются без вызова GPU;
 * - Бэкфилл беседы делегирован в потоковый `runConversationBackfill` (транзакции ≤ 40 чанков + TOCTOU).
 */
@Injectable()
export class ChatEpisodeEmbedService {
  constructor(
    private readonly chunksRepo: SearchChunksRepository,
    @Inject(EMBEDDING_PROVIDER) private readonly embeddings: EmbeddingProvider,
    private readonly logger: PinoLogger,
    @Optional() @Inject(CHAT_EPISODE_READER) private readonly chatReader?: ChatEpisodeReader,
  ) {
    this.logger.setContext(ChatEpisodeEmbedService.name);
  }

  /** Инкрементально пересобирает один скоуп чата: тред или временное окно основной ленты. */
  async processChatEpisode(
    opts: {
      conversationId: string;
      threadRootId: string | null;
      pivotMessageId?: string;
      /** Потолок чанков на один проход (по умолчанию `MAX_CHAT_EMBED_CHUNKS_PER_PASS`; в бэкфилле — Infinity). */
      maxChunksPerPass?: number;
    },
    signal?: AbortSignal,
    attempt = 0,
    vectorCache = new Map<string, number[]>(),
    prefetchedScope?: ChatEpisodeScopeSnapshot,
  ): Promise<ProcessSourceEmbedResult> {
    assertChatEmbedNotAborted(signal);
    if (!this.chatReader) {
      return { status: 'disabled', embedded: 0, skipped: 0, deleted: 0 };
    }

    const loadScope = (): Promise<ChatEpisodeScopeSnapshot> =>
      opts.threadRootId !== null
        ? this.chatReader!.loadThreadScope(
            opts.conversationId,
            opts.threadRootId,
            opts.pivotMessageId ? { pivotMessageId: opts.pivotMessageId } : undefined,
          )
        : this.chatReader!.loadMainWindowScope(opts.conversationId, {
            pivotMessageId: opts.pivotMessageId,
            gapMs: CHAT_EPISODE_GAP_MS,
          });

    const scope = prefetchedScope ?? (await loadScope());
    if (scope.confidential || scope.deleted) {
      const deleted = await this.purgeConversationScope(
        opts.conversationId,
        scope.coveredMessageIds,
      );
      return { status: 'deleted', embedded: 0, skipped: 0, deleted };
    }
    if (!this.embeddings.isAvailable()) {
      return { status: 'disabled', embedded: 0, skipped: 0, deleted: 0 };
    }

    const prepared = buildChatEpisodeChunks(scope);
    const existing =
      opts.threadRootId !== null
        ? await this.chunksRepo.findThreadTextSignatures(opts.conversationId, opts.threadRootId)
        : await this.chunksRepo.findMainFeedTextSignatures(
            opts.conversationId,
            scope.coveredMessageIds,
          );

    const activeModel = this.embeddings.modelName();
    const coveredGuard = scope.truncated ? new Set(scope.coveredMessageIds) : undefined;
    const { toEmbed, deleteIds, skipped } = diffChatChunks(
      prepared,
      existing,
      activeModel,
      coveredGuard,
    );
    if (toEmbed.length === 0 && deleteIds.length === 0) {
      return { status: 'unchanged', embedded: 0, skipped, deleted: 0 };
    }

    // Pre-flight проверка `search_documents` ДО расхода GPU (#1278): конфиденциальные сразу сносятся
    // (ADR-0050), а ещё не доехавшие по outbox якоря не сжигают видеокарту впустую.
    const preflight = await preflightChatEpisodeDocs(this.chunksRepo, toEmbed);
    if (preflight.confidential) {
      const deleted = await this.purgeConversationScope(
        opts.conversationId,
        scope.coveredMessageIds,
      );
      return { status: 'deleted', embedded: 0, skipped: 0, deleted };
    }
    const { readyToEmbed, docReadySet, hasProjectionLag } = preflight;

    const maxPerPass = opts.maxChunksPerPass ?? MAX_CHAT_EMBED_CHUNKS_PER_PASS;
    const hasBudgetRemainder = readyToEmbed.length > maxPerPass;
    const batchToEmbed = hasBudgetRemainder ? readyToEmbed.slice(0, maxPerPass) : readyToEmbed;
    const isPartialPass = hasProjectionLag || hasBudgetRemainder;
    // При неполном проходе устаревшие чанки не удаляем, чтобы не оставлять дыр до сходимости.
    const effectiveDeleteIds = isPartialPass ? [] : deleteIds;

    await this.computeVectors(batchToEmbed, vectorCache, signal);
    assertChatEmbedNotAborted(signal);

    if (batchToEmbed.length > 0) {
      const fresh = await loadScope();
      if (fresh.confidential || fresh.deleted) {
        const deleted = await this.purgeConversationScope(
          opts.conversationId,
          fresh.coveredMessageIds,
        );
        return { status: 'deleted', embedded: 0, skipped: 0, deleted };
      }
      if (scopeDigest(scope) !== scopeDigest(fresh)) {
        // Progressive Append-Only Commit (#1278): сохраняем неизменённые закрытые окна
        // под тем же `FOR SHARE OF d` (ADR-0050) и возвращаем `hasMore: true` для хвоста.
        const reusableFresh = selectReusableChatChunks(
          batchToEmbed,
          buildChatEpisodeChunks(fresh),
          vectorCache,
          docReadySet,
        );
        if (reusableFresh.length > 0) {
          return this.commitChunksOrPurge(
            opts.conversationId,
            fresh.coveredMessageIds,
            reusableFresh,
            [],
            activeModel,
            vectorCache,
            skipped,
            true,
            signal,
          );
        }
        if (attempt < MAX_TOCTOU_RETRIES) {
          return this.processChatEpisode(opts, signal, attempt + 1, vectorCache, fresh);
        }
        // Непрерывный поток в единственном открытом окне: отдаём слот воркера через `hasMore: true`.
        this.logger.debug(
          { conversationId: opts.conversationId, threadRootId: opts.threadRootId },
          'Активный чат изменился во время GPU без готовых окон — переносим догон в очередь',
        );
        return { status: 'unchanged', embedded: 0, skipped, deleted: 0, hasMore: true };
      }
    }

    return this.commitChunksOrPurge(
      opts.conversationId,
      scope.coveredMessageIds,
      batchToEmbed,
      effectiveDeleteIds,
      activeModel,
      vectorCache,
      skipped,
      isPartialPass,
      signal,
    );
  }

  /** Атомарно записывает готовые чанки (и удаления) в `search_chunks` либо сносит скоуп при ADR-0050. */
  private async commitChunksOrPurge(
    conversationId: string,
    coveredMessageIds: readonly string[],
    chunks: readonly PreparedSearchChunk[],
    deleteIds: readonly string[],
    activeModel: string,
    vectorCache: ReadonlyMap<string, number[]>,
    skipped: number,
    hasMore: boolean,
    signal?: AbortSignal,
  ): Promise<ProcessSourceEmbedResult> {
    assertChatEmbedNotAborted(signal);
    const upserts = toChunkUpsertItems(chunks, activeModel, vectorCache);
    const syncRes = await syncChatChunksInBoundedTxs(this.chunksRepo, upserts, deleteIds, signal);
    if (syncRes.skippedConfidential > 0) {
      const purged = await this.purgeConversationScope(conversationId, coveredMessageIds);
      return { status: 'deleted', embedded: 0, skipped: 0, deleted: purged };
    }
    return {
      status: 'updated',
      embedded: upserts.length,
      skipped,
      deleted: deleteIds.length,
      ...(hasMore ? { hasMore: true } : {}),
    };
  }

  /** Запускает потоковый идемпотентный бэкфилл беседы (основная лента + живые и мёртвые треды). */
  async processConversationBackfill(
    conversationId: string,
    signal?: AbortSignal,
  ): Promise<ProcessSourceEmbedResult> {
    assertChatEmbedNotAborted(signal);
    if (!this.chatReader) {
      return { status: 'disabled', embedded: 0, skipped: 0, deleted: 0 };
    }
    return runConversationBackfill(
      {
        chunksRepo: this.chunksRepo,
        embeddings: this.embeddings,
        chatReader: this.chatReader,
        logger: this.logger,
        computeVectors: (toEmbed, cache, sig) => this.computeVectors(toEmbed, cache, sig),
        processThread: async (convId, rootId, sig) => {
          const res = await this.processChatEpisode(
            {
              conversationId: convId,
              threadRootId: rootId,
              maxChunksPerPass: Number.POSITIVE_INFINITY,
            },
            sig,
          );
          // При неполном проходе треда (лаг проекции или TOCTOU) не даём бэкфиллу поставить
          // постоянный водяной знак `markChatBackfillCompleted` — повторяем через BullMQ (#1278).
          if (res.hasMore) {
            throw new SearchChunkProjectionLagError(
              `Chat thread backfill incomplete for ${convId}:${rootId}, retrying without watermark`,
            );
          }
          return res;
        },
      },
      conversationId,
      signal,
    );
  }

  /** Вычисляет эмбеддинги только для уникальных по `contentSha256` чанков, отсутствующих в `vectorCache`. */
  private async computeVectors(
    toEmbed: readonly PreparedSearchChunk[],
    vectorCache: Map<string, number[]>,
    signal?: AbortSignal,
  ): Promise<void> {
    const uncached = collectUncachedChunks(toEmbed, vectorCache);
    if (uncached.length === 0) return;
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

  /** Сносит все чанки удалённой или конфиденциальной беседы и её затронутых сообщений (ADR-0050). */
  private async purgeConversationScope(
    conversationId: string,
    coveredMessageIds: readonly string[],
  ): Promise<number> {
    let deleted = await this.chunksRepo.deleteByConversation(conversationId);
    if (coveredMessageIds.length > 0) {
      deleted += await this.chunksRepo.deleteMessageTextByMessageIds(coveredMessageIds);
    }
    return deleted;
  }
}
