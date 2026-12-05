import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import type { SearchSourceType } from '@nodus/contracts';
import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import {
  EMBEDDING_PROVIDER,
  type EmbeddingProvider,
} from '../../../core/ports/embedding-provider.port.js';
import { createRedisClient } from '../../../core/redis/redis-connection.js';

/** Имя очереди BullMQ для фоновой векторизации чанков (без двоеточий — ограничение BullMQ). */
export const SEARCH_EMBED_QUEUE = 'search-embed';
/** Общий префикс ключей BullMQ портала. */
export const SEARCH_EMBED_QUEUE_PREFIX = 'nodus';

/** Приоритеты очереди `search-embed`: свежие события выше бэкфилла (меньше = выше). */
export const SEARCH_EMBED_PRIORITY = {
  fresh: 1,
  backfill: 10,
} as const;

/** Payload одной задачи пересчёта чанков сущности в очереди `search-embed`. */
export interface SearchEmbedJobData {
  sourceType: SearchSourceType;
  sourceId: string;
}

/**
 * Продюсер BullMQ-очереди `search-embed` (#1251):
 * ставит задачи инкрементальной векторизации вложений и документов с дедупликацией
 * по `jobId` и приоритетами `fresh (1)` / `backfill (10)`.
 * При `SEARCH_SEMANTIC_ENABLED=false` не создаёт Redis-подключение и является no-op.
 */
@Injectable()
export class SearchEmbedQueue implements OnModuleDestroy {
  private readonly connection: Redis | null;
  private readonly queue: Queue<SearchEmbedJobData> | null;

  constructor(
    @Inject(EMBEDDING_PROVIDER) private readonly embeddings: EmbeddingProvider,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(SearchEmbedQueue.name);
    const redisUrl = process.env.REDIS_URL;
    if (!this.embeddings.isAvailable() || !redisUrl) {
      this.connection = null;
      this.queue = null;
      return;
    }
    this.connection = createRedisClient(redisUrl, 'api:bull:search-embed', {
      maxRetriesPerRequest: null,
    });
    this.queue = new Queue<SearchEmbedJobData>(SEARCH_EMBED_QUEUE, {
      connection: this.connection,
      prefix: SEARCH_EMBED_QUEUE_PREFIX,
    });
  }

  /** Ставит задачу пересчёта чанков сущности в очередь (идемпотентно по `jobId`, без потери обновлений во время `active`). */
  async enqueueSource(
    sourceType: SearchSourceType,
    sourceId: string,
    priority: number = SEARCH_EMBED_PRIORITY.fresh,
  ): Promise<boolean> {
    if (!this.queue) return false;
    const jobId = `embed-${sourceType}-${sourceId}`;
    const baseOpts = {
      priority,
      attempts: 3,
      backoff: { type: 'exponential' as const, delay: 5_000 },
      removeOnComplete: true,
      removeOnFail: 200,
    };
    try {
      const existing =
        typeof this.queue.getJob === 'function' ? await this.queue.getJob(jobId) : undefined;
      if (existing) {
        const state = await existing.getState();
        if (state === 'active') {
          // Основной джоб уже вычисляет эмбеддинги: ставим отложенный дедуплицированный повтор,
          // чтобы не потерять правку документа/вложений, пришедшую во время инференса.
          await this.queue.add(
            'embed-source',
            { sourceType, sourceId },
            { ...baseOpts, jobId: `embed-rerun-${sourceType}-${sourceId}`, delay: 500 },
          );
          return true;
        }
        if (state === 'failed') {
          // Очищаем упавший джоб с тем же jobId, иначе BullMQ молча проигнорирует новую постановку.
          await existing.remove().catch(() => undefined);
        }
      }
      await this.queue.add('embed-source', { sourceType, sourceId }, { ...baseOpts, jobId });
      return true;
    } catch (error) {
      // Сбой постановки в Redis не должен ронять основную FTS-индексацию (I9/best-effort).
      this.logger.warn(
        { err: error, sourceType, sourceId },
        'Не удалось поставить задачу в search-embed',
      );
      return false;
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.queue) await this.queue.close();
    if (this.connection) this.connection.disconnect();
  }
}
