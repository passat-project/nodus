import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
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
/** Порог глубины очереди `search-embed`, ниже которого свипер подкидывает новую пачку. */
export const EMBED_SWEEP_LOW_WATERMARK = 200;
/** Размер одной пачки авто-добора векторов. */
export const EMBED_SWEEP_BATCH_SIZE = 100;

/**
 * Автономный фоновый добор векторных чанков `search_chunks` (#1899, #1861):
 * раз в 15 минут проверяет глубину очереди `search-embed` — если `< 200`, подбирает до 100
 * неконфиденциальных документов (`ai_excluded = false`, без чанков текущей модели) в порядке
 * приоритета (`kb_page` → `letter` → `project` → `employee` → `task` → `file`) и ставит
 * с приоритетом `backfill`, не допуская переполнения Redis.
 */
@Injectable()
export class SearchEmbedAutonomySweeper implements OnModuleInit, OnModuleDestroy {
  private initTimer: ReturnType<typeof setTimeout> | null = null;
  private intervalTimer: ReturnType<typeof setInterval> | null = null;
  private running = false;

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

  /** Один идемпотентный цикл добора невекторизованных документов с backpressure. */
  async sweepOnce(): Promise<number> {
    if (this.running || !this.embeddings.isAvailable()) return 0;
    this.running = true;
    try {
      const pending = await this.embedQueue.getPendingCount();
      if (pending >= EMBED_SWEEP_LOW_WATERMARK) return 0;

      const model = process.env.EMBEDDING_MODEL?.trim() || DEFAULT_EMBEDDING_MODEL;
      const rows = await this.repository.findCandidates(model, EMBED_SWEEP_BATCH_SIZE);
      if (rows.length === 0) return 0;

      const enqueued = await this.embedQueue.enqueueSourcesBulk(
        rows,
        SEARCH_EMBED_PRIORITY.backfill,
      );
      if (enqueued > 0) {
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
}
