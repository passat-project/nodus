import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { SearchSourceType } from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import { DEFAULT_EMBEDDING_MODEL } from '../../../core/ai-search/ai-search.module.js';
import {
  EMBEDDING_PROVIDER,
  type EmbeddingProvider,
} from '../../../core/ports/embedding-provider.port.js';
import { isWorkersDisabled } from '../../../core/redis/bullmq-helpers.js';
import { SearchEmbedAutonomyRepository } from './search-embed-autonomy.repository.js';
import { SEARCH_EMBED_PRIORITY, SearchEmbedQueue } from './search-embed.queue.js';

/** Интервал фонового авто-добора векторных чанков (15 минут). */
const EMBED_SWEEP_INTERVAL_MS = 15 * 60_000;
/** Пауза перед первым тиком после старта API (3 минуты). */
const EMBED_SWEEP_INITIAL_DELAY_MS = 3 * 60_000;
/** Сколько тиков пропустить после пустого прохода (backoff 15 → 60 мин). */
const IDLE_BACKOFF_TICKS = 3;
/** TTL пропуска недавно поставленных документов (защита от starvation на пустом Markdown, 6 ч). */
const RECENTLY_ENQUEUED_TTL_MS = 6 * 3_600_000;
/** Потолок кэша недавно поставленных документов. */
const MAX_RECENTLY_ENQUEUED = 5_000;
/** Порог глубины очереди `search-embed`, ниже которого свипер подкидывает новую пачку. */
export const EMBED_SWEEP_LOW_WATERMARK = 200;
/** Размер одной пачки авто-добора векторов. */
export const EMBED_SWEEP_BATCH_SIZE = 100;

/**
 * Автономный фоновый добор векторных чанков `search_chunks` (#1899, #1861):
 * раз в 15 минут (60 минут в простое) проверяет глубину очереди `search-embed` fail-closed —
 * если Redis готов и глубина `< 200`, подбирает до 100 осмысленных неконфиденциальных документов
 * (`ai_excluded = false`, без чанков текущей модели) в порядке приоритета и ставит с `backfill`.
 */
@Injectable()
export class SearchEmbedAutonomySweeper implements OnModuleInit, OnModuleDestroy {
  private initTimer: ReturnType<typeof setTimeout> | null = null;
  private intervalTimer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private idleSkipRemaining = 0;
  private readonly recentlyEnqueued = new Map<string, number>();

  constructor(
    @Inject(EMBEDDING_PROVIDER) private readonly embeddings: EmbeddingProvider,
    private readonly repository: SearchEmbedAutonomyRepository,
    private readonly embedQueue: SearchEmbedQueue,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(SearchEmbedAutonomySweeper.name);
  }

  onModuleInit(): void {
    const enabled = process.env.SEARCH_EMBED_AUTO_BACKFILL_ENABLED?.trim().toLowerCase();
    if (
      enabled === 'false' ||
      enabled === '0' ||
      isWorkersDisabled() ||
      !this.embeddings.isAvailable()
    ) {
      return;
    }
    this.initTimer = setTimeout(() => {
      void this.sweepOnce();
      this.intervalTimer = setInterval(() => {
        if (this.idleSkipRemaining > 0) {
          this.idleSkipRemaining -= 1;
          return;
        }
        void this.sweepOnce();
      }, EMBED_SWEEP_INTERVAL_MS);
      this.intervalTimer.unref?.();
    }, EMBED_SWEEP_INITIAL_DELAY_MS);
    this.initTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.initTimer) clearTimeout(this.initTimer);
    if (this.intervalTimer) clearInterval(this.intervalTimer);
    this.initTimer = null;
    this.intervalTimer = null;
  }

  /** Один идемпотентный цикл добора невекторизованных документов с fail-closed backpressure. */
  async sweepOnce(): Promise<number> {
    if (this.running || !this.embeddings.isAvailable()) return 0;
    this.running = true;
    try {
      const pending = await this.embedQueue.getPendingCount();
      if (pending === null || pending >= EMBED_SWEEP_LOW_WATERMARK) return 0;

      const excludeIdsByType = this.buildExcludeIdsMap();
      const model = process.env.EMBEDDING_MODEL?.trim() || DEFAULT_EMBEDDING_MODEL;
      const rows = await this.repository.findCandidates(
        model,
        EMBED_SWEEP_BATCH_SIZE,
        excludeIdsByType,
      );
      if (rows.length === 0) {
        this.idleSkipRemaining = IDLE_BACKOFF_TICKS;
        return 0;
      }
      this.idleSkipRemaining = 0;

      const enqueued = await this.embedQueue.enqueueSourcesBulk(
        rows,
        SEARCH_EMBED_PRIORITY.backfill,
      );
      if (enqueued > 0) {
        this.rememberEnqueued(rows);
        this.logger.info(
          { enqueued, pendingBefore: pending },
          'Авто-добор векторов поставил пачку документов',
        );
      }
      return enqueued;
    } catch (error) {
      this.logger.warn({ err: error }, 'Ошибка фонового авто-добора векторов');
      return 0;
    } finally {
      this.running = false;
    }
  }

  /** Строит карту недавно поставленных ID по типам и удаляет просроченные записи (TTL 6 ч). */
  private buildExcludeIdsMap(): Map<SearchSourceType, string[]> {
    const now = Date.now();
    const byType = new Map<SearchSourceType, string[]>();
    for (const [key, ts] of this.recentlyEnqueued) {
      if (now - ts >= RECENTLY_ENQUEUED_TTL_MS) {
        this.recentlyEnqueued.delete(key);
        continue;
      }
      const sep = key.indexOf(':');
      if (sep <= 0) continue;
      const type = key.slice(0, sep) as SearchSourceType;
      const id = key.slice(sep + 1);
      const list = byType.get(type);
      if (list) list.push(id);
      else byType.set(type, [id]);
    }
    return byType;
  }

  /** Запоминает поставленные документы с ограничением размера кэша. */
  private rememberEnqueued(
    rows: readonly { sourceType: SearchSourceType; sourceId: string }[],
  ): void {
    const now = Date.now();
    for (const row of rows) {
      if (this.recentlyEnqueued.size >= MAX_RECENTLY_ENQUEUED) {
        const oldestKey = this.recentlyEnqueued.keys().next().value;
        if (oldestKey !== undefined) this.recentlyEnqueued.delete(oldestKey);
      }
      this.recentlyEnqueued.set(`${row.sourceType}:${row.sourceId}`, now);
    }
  }
}
