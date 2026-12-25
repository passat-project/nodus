import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import type { SearchSourceType } from '@nodus/contracts';
import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import {
  EMBEDDING_PROVIDER,
  type EmbeddingProvider,
} from '../../../core/ports/embedding-provider.port.js';
import { prepareJobIdForEnqueue } from '../../../core/redis/bullmq-helpers.js';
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

/** Потолок глубины очереди `search-embed` для фонового бэкфилла (защита Redis от OOM, #1861). */
export const DEFAULT_MAX_BACKFILL_QUEUE = 15_000;
const BACKFILL_DEPTH_CACHE_TTL_MS = 3_000;
const BACKFILL_SATURATED_LOG_TTL_MS = 30_000;

/** Читает потолок глубины фоновой очереди из `SEARCH_EMBED_MAX_BACKFILL_QUEUE`. */
export function resolveMaxBackfillQueue(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.SEARCH_EMBED_MAX_BACKFILL_QUEUE);
  if (!Number.isFinite(raw)) return DEFAULT_MAX_BACKFILL_QUEUE;
  return Math.max(100, Math.min(200_000, Math.trunc(raw)));
}

/** Debounce-задержка (2 мин) для векторизации свежих сообщений чата в эпизоды/треды (#1269). */
export const CHAT_EMBED_DEBOUNCE_MS = 120_000;
/** Короткая debounce-задержка (5 с) для пересборки эпизода/треда после правки или удаления (#1269). */
export const CHAT_EMBED_EDIT_DEBOUNCE_MS = 5_000;

/** Payload задачи пересчёта чанков сущности (или вложений сообщения) в очереди `search-embed`. */
export interface SearchEmbedSourceJobData {
  kind?: 'source';
  sourceType: SearchSourceType;
  sourceId: string;
}

/** Payload задачи пересборки эпизода или треда чата с debounce (#1269). */
export interface SearchEmbedChatEpisodeJobData {
  kind: 'chat-episode';
  conversationId: string;
  threadRootId: string | null;
  pivotMessageId?: string;
}

/** Payload задачи полного бэкфилла всех эпизодов и тредов одной беседы (#1269). */
export interface SearchEmbedChatBackfillJobData {
  kind: 'chat-conversation-backfill';
  conversationId: string;
}

/** Объединённый payload очереди `search-embed` (обратно-совместим с задачами без поля `kind`). */
export type SearchEmbedJobData =
  SearchEmbedSourceJobData | SearchEmbedChatEpisodeJobData | SearchEmbedChatBackfillJobData;

/**
 * Продюсер BullMQ-очереди `search-embed` (#1251, #1269):
 * - ставит задачи инкрементальной векторизации документов и вложений с дедупликацией по `jobId`;
 * - ставит отложенные (debounce 2 мин / 5 с) задачи пересборки эпизодов и тредов чата;
 * - при `SEARCH_SEMANTIC_ENABLED=false` не создаёт Redis-подключение и является no-op.
 */
@Injectable()
export class SearchEmbedQueue implements OnModuleDestroy {
  private readonly connection: Redis | null;
  private readonly queue: Queue<SearchEmbedJobData> | null;
  private readonly maxBackfillQueue: number;
  private cachedDepth: { count: number; checkedAt: number } | null = null;
  private lastSaturatedLogAt = 0;

  constructor(
    @Inject(EMBEDDING_PROVIDER) private readonly embeddings: EmbeddingProvider,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(SearchEmbedQueue.name);
    this.maxBackfillQueue = resolveMaxBackfillQueue();
    const redisUrl = process.env.REDIS_URL;
    if (!this.embeddings.isAvailable() || !redisUrl) {
      this.connection = null;
      this.queue = null;
      return;
    }
    // Fail-fast настройки продюсера (#1709): сбой Redis не подвешивает EventDispatcher и HTTP.
    this.connection = createRedisClient(redisUrl, 'api:bull:search-embed', {
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    });
    this.queue = new Queue<SearchEmbedJobData>(SEARCH_EMBED_QUEUE, {
      connection: this.connection,
      prefix: SEARCH_EMBED_QUEUE_PREFIX,
    });
    // Перехватываем фоновые ошибки Redis-очереди в PinoLogger вместо сырого stderr BullMQ (I7).
    if (typeof this.queue.on === 'function') {
      this.queue.on('error', (err) => {
        this.logger.warn({ err }, 'Ошибка Redis-соединения очереди search-embed');
      });
    }
  }

  /** Ставит задачу пересчёта чанков сущности (для `message` — только вложений) идемпотентно по `jobId`. */
  async enqueueSource(
    sourceType: SearchSourceType,
    sourceId: string,
    priority: number = SEARCH_EMBED_PRIORITY.fresh,
  ): Promise<boolean> {
    return this.enqueueDeduplicated(
      'embed-source',
      `embed-${sourceType}-${sourceId}`,
      `embed-rerun-${sourceType}-${sourceId}`,
      { kind: 'source', sourceType, sourceId },
      { priority, delayMs: 0, rerunDelayMs: 500 },
    );
  }

  /** Батчево ставит пачку источников в `search-embed` с ограниченной конкурентностью и fail-fast по Redis (W11-08, #1709). */
  async enqueueSourcesBulk(
    items: readonly { sourceType: SearchSourceType; sourceId: string }[],
    priority: number = SEARCH_EMBED_PRIORITY.fresh,
  ): Promise<number> {
    if (!this.queue || items.length === 0) return 0;
    if (this.connection && this.connection.status !== 'ready') {
      this.logger.warn(
        { count: items.length, redisStatus: this.connection.status },
        'SearchEmbedQueue: Redis not ready, skipping bulk enqueue',
      );
      return 0;
    }
    const deduped = [
      ...new Map(items.map((item) => [`${item.sourceType}:${item.sourceId}`, item])).values(),
    ];
    const CONCURRENCY = 8;
    let enqueued = 0;
    for (let i = 0; i < deduped.length; i += CONCURRENCY) {
      if (this.connection && this.connection.status !== 'ready') {
        this.logger.warn(
          { enqueued, remaining: deduped.length - i, redisStatus: this.connection.status },
          'SearchEmbedQueue: Redis disconnected mid-bulk, stopping enqueue',
        );
        break;
      }
      const results = await Promise.all(
        deduped
          .slice(i, i + CONCURRENCY)
          .map((item) => this.enqueueSource(item.sourceType, item.sourceId, priority)),
      );
      enqueued += results.filter(Boolean).length;
    }
    return enqueued;
  }

  /** Ставит отложенную (trailing-edge debounce) задачу пересборки эпизода или треда чата (#1269).
   * Повторные сообщения в течение окна `delayMs` переиспользуют уже запланированный джоб без
   * голодания (starvation) и без лишних прогонов GPU.
   */
  async enqueueChatEpisode(opts: {
    conversationId: string;
    threadRootId: string | null;
    pivotMessageId?: string;
    delayMs?: number;
    priority?: number;
  }): Promise<boolean> {
    const scopeKey = opts.threadRootId
      ? opts.pivotMessageId
        ? `thread-${opts.conversationId}-${opts.threadRootId}-${opts.pivotMessageId}`
        : `thread-${opts.conversationId}-${opts.threadRootId}`
      : opts.pivotMessageId
        ? `win-${opts.conversationId}-${opts.pivotMessageId}`
        : `tail-${opts.conversationId}`;
    const delayMs = opts.delayMs ?? CHAT_EMBED_DEBOUNCE_MS;
    const priority = opts.priority ?? SEARCH_EMBED_PRIORITY.fresh;
    return this.enqueueDeduplicated(
      'embed-chat-episode',
      `embed-chat-${scopeKey}`,
      `embed-chat-rerun-${scopeKey}`,
      {
        kind: 'chat-episode',
        conversationId: opts.conversationId,
        threadRootId: opts.threadRootId,
        ...(opts.pivotMessageId ? { pivotMessageId: opts.pivotMessageId } : {}),
      },
      { priority, delayMs, rerunDelayMs: Math.max(500, delayMs) },
    );
  }

  /** Ставит задачу полного бэкфилла всех эпизодов и тредов указанной беседы (#1269). */
  async enqueueChatConversationBackfill(
    conversationId: string,
    priority: number = SEARCH_EMBED_PRIORITY.backfill,
  ): Promise<boolean> {
    return this.enqueueDeduplicated(
      'embed-chat-backfill',
      `embed-chat-backfill-${conversationId}`,
      `embed-chat-backfill-rerun-${conversationId}`,
      { kind: 'chat-conversation-backfill', conversationId },
      { priority, delayMs: 0, rerunDelayMs: 2_000 },
    );
  }

  /** Возвращает число ожидающих/отложенных/активных задач в `search-embed` или `null` при сбое/неготовности Redis (fail-closed, #1861). */
  async getPendingCount(): Promise<number | null> {
    if (!this.queue || (this.connection?.status && this.connection.status !== 'ready')) return null;
    if (typeof this.queue.getJobCounts !== 'function') return null;
    try {
      const counts = await this.queue.getJobCounts('wait', 'prioritized', 'active', 'delayed');
      return (
        (counts.wait ?? 0) +
        (counts.prioritized ?? 0) +
        (counts.active ?? 0) +
        (counts.delayed ?? 0)
      );
    } catch {
      return null;
    }
  }

  /** Проверяет, достигла ли очередь порога backpressure для фонового бэкфилла (fail-closed при `null`, кэш 3 с, #1861). */
  private async isBackfillSaturated(): Promise<boolean> {
    const now = Date.now();
    if (this.cachedDepth && now - this.cachedDepth.checkedAt < BACKFILL_DEPTH_CACHE_TTL_MS) {
      return this.cachedDepth.count >= this.maxBackfillQueue;
    }
    const count = await this.getPendingCount();
    if (count === null) {
      // Fail-closed для фонового бэкфилла: при сбое/неготовности Redis не добиваем его лишней нагрузкой.
      return true;
    }
    this.cachedDepth = { count, checkedAt: now };
    return count >= this.maxBackfillQueue;
  }

  /** Единый хелпер дедуплицированной постановки задачи с обработкой `active → rerun`, backpressure и fail-open I9. */
  private async enqueueDeduplicated(
    jobName: string,
    jobId: string,
    rerunJobId: string,
    data: SearchEmbedJobData,
    opts: { priority: number; delayMs: number; rerunDelayMs: number },
  ): Promise<boolean> {
    if (!this.queue) return false;
    if (this.connection && this.connection.status && this.connection.status !== 'ready') {
      this.logger.warn(
        { jobName, jobId, redisStatus: this.connection.status },
        'Пропуск постановки в search-embed: Redis не в состоянии ready',
      );
      return false;
    }
    // Backpressure (#1861): фоновый бэкфилл не переполняет Redis; живые пользовательские события (`fresh`) проходят всегда.
    if (opts.priority >= SEARCH_EMBED_PRIORITY.backfill && (await this.isBackfillSaturated())) {
      const now = Date.now();
      if (now - this.lastSaturatedLogAt >= BACKFILL_SATURATED_LOG_TTL_MS) {
        this.lastSaturatedLogAt = now;
        this.logger.warn(
          { depth: this.cachedDepth?.count, maxBackfillQueue: this.maxBackfillQueue },
          'SearchEmbedQueue: фоновый бэкфилл приостановлен по backpressure очереди',
        );
      }
      return false;
    }
    const baseOpts = {
      priority: opts.priority,
      attempts: 3,
      backoff: { type: 'exponential' as const, delay: 5_000 },
      removeOnComplete: true,
      removeOnFail: 200,
    };
    try {
      const prepareOpts = {
        priority: opts.priority,
        shortenDelayMs: opts.delayMs,
        removeCompleted: true,
      };
      const state = await prepareJobIdForEnqueue(this.queue, jobId, prepareOpts);
      if (state === 'reused') return true;
      // Если основной `jobId` уже завершился, проверяем, не ждёт ли уже отложенный `rerunJobId` (#1269).
      const rerunState = await prepareJobIdForEnqueue(this.queue, rerunJobId, {
        priority: opts.priority,
        shortenDelayMs: opts.rerunDelayMs,
        removeCompleted: true,
      });
      if (rerunState === 'reused') return true;
      if (state === 'active') {
        // Если оба (`jobId` и `rerunJobId`) активны (stall recovery), используем отдельный `rerun2` слот.
        const targetId = rerunState === 'active' ? `${rerunJobId}-2` : rerunJobId;
        if (rerunState === 'active') {
          const fallbackState = await prepareJobIdForEnqueue(this.queue, targetId, {
            priority: opts.priority,
            shortenDelayMs: opts.rerunDelayMs,
            removeCompleted: true,
          });
          if (fallbackState === 'reused') return true;
        }
        await this.queue.add(jobName, data, {
          ...baseOpts,
          jobId: targetId,
          delay: opts.rerunDelayMs,
        });
        return true;
      }
      await this.queue.add(jobName, data, {
        ...baseOpts,
        jobId,
        ...(opts.delayMs > 0 ? { delay: opts.delayMs } : {}),
      });
      if (opts.priority >= SEARCH_EMBED_PRIORITY.backfill && this.cachedDepth) {
        this.cachedDepth.count += 1;
      }
      return true;
    } catch (error) {
      this.logger.warn(
        { err: error, jobName, jobId },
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
