import {
  Inject,
  Injectable,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import {
  EMBEDDING_PROVIDER,
  type EmbeddingProvider,
} from '../../../core/ports/embedding-provider.port.js';
import { isWorkersDisabled } from '../../../core/redis/bullmq-helpers.js';
import { createRedisClient } from '../../../core/redis/redis-connection.js';
import { ChatEpisodeEmbedService } from './chat-episode-embed.service.js';
import {
  SEARCH_EMBED_PRIORITY,
  SEARCH_EMBED_QUEUE,
  SEARCH_EMBED_QUEUE_PREFIX,
  SearchEmbedQueue,
  type SearchEmbedJobData,
} from './search-embed.queue.js';
import { SearchEmbedService } from './search-embed.service.js';

/** Время удержания блокировки задачи BullMQ (60 с с запасом под многостраничные PDF). */
const EMBED_WORKER_LOCK_DURATION_MS = 60_000;
/** Пауза перед догоном следующей порции чанков чата (уступает слот другим беседам/документам, #1278). */
const CHAT_EMBED_CONTINUATION_DELAY_MS = 1_500;
/** Пауза перед повтором, если активное окно изменилось без готовых чанков (#1278). */
const CHAT_EMBED_BUSY_RETRY_DELAY_MS = 5_000;

/**
 * In-process BullMQ-воркер очереди `search-embed` (#1251):
 * - `concurrency: 1` (одна GPU / не конкурирует с горячими запросами `Ctrl+K`);
 * - `heartbeat: false` на Redis-соединении воркера (обязательно для блокирующего `BZPOPMIN`);
 * - при `SEARCH_SEMANTIC_ENABLED=false` не поднимает соединение и не потребляет ресурсы.
 */
@Injectable()
export class SearchEmbedWorker implements OnModuleInit, OnModuleDestroy {
  private connection: Redis | null = null;
  private worker: Worker<SearchEmbedJobData> | null = null;
  /** Контроллер отмены активного батча при graceful shutdown (#1264). */
  private shutdownController = new AbortController();

  constructor(
    @Inject(EMBEDDING_PROVIDER) private readonly embeddings: EmbeddingProvider,
    private readonly embedService: SearchEmbedService,
    private readonly chatEpisodeEmbed: ChatEpisodeEmbedService,
    private readonly logger: PinoLogger,
    @Optional() private readonly embedQueue?: SearchEmbedQueue,
  ) {
    this.logger.setContext(SearchEmbedWorker.name);
  }

  onModuleInit(): void {
    const redisUrl = process.env.REDIS_URL;
    if (isWorkersDisabled() || !this.embeddings.isAvailable() || !redisUrl) return;
    this.shutdownController = new AbortController();

    this.connection = createRedisClient(
      redisUrl,
      'api:bull:search-embed:worker',
      { maxRetriesPerRequest: null },
      { heartbeat: false },
    );
    this.worker = new Worker<SearchEmbedJobData>(
      SEARCH_EMBED_QUEUE,
      (job: Job<SearchEmbedJobData>) => this.handleJob(job),
      {
        connection: this.connection,
        prefix: SEARCH_EMBED_QUEUE_PREFIX,
        concurrency: 1,
        lockDuration: EMBED_WORKER_LOCK_DURATION_MS,
      },
    );
    this.worker.on('error', (error) => {
      this.logger.warn({ err: error }, 'Ошибка Redis/соединения воркера search-embed');
    });
    this.worker.on('failed', (job, error) => {
      this.logger.warn(
        {
          jobId: job?.id,
          kind: job?.data?.kind ?? 'source',
          err: error,
        },
        'Ошибка фоновой векторизации search-embed',
      );
    });
  }

  private async handleJob(job: Job<SearchEmbedJobData>): Promise<void> {
    const data = job.data;
    if (data.kind === 'chat-episode') {
      const res = await this.chatEpisodeEmbed.processChatEpisode(
        {
          conversationId: data.conversationId,
          threadRootId: data.threadRootId,
          pivotMessageId: data.pivotMessageId,
        },
        this.shutdownController.signal,
      );
      if (res.hasMore && !this.shutdownController.signal.aborted && this.embedQueue) {
        await this.embedQueue.enqueueChatEpisode({
          conversationId: data.conversationId,
          threadRootId: data.threadRootId,
          ...(data.pivotMessageId ? { pivotMessageId: data.pivotMessageId } : {}),
          delayMs:
            res.embedded > 0 ? CHAT_EMBED_CONTINUATION_DELAY_MS : CHAT_EMBED_BUSY_RETRY_DELAY_MS,
          priority: SEARCH_EMBED_PRIORITY.fresh,
        });
      }
      return;
    }
    if (data.kind === 'chat-conversation-backfill') {
      await this.chatEpisodeEmbed.processConversationBackfill(
        data.conversationId,
        this.shutdownController.signal,
      );
      return;
    }
    await this.embedService.processSource(
      data.sourceType,
      data.sourceId,
      this.shutdownController.signal,
    );
  }

  async onModuleDestroy(): Promise<void> {
    this.shutdownController.abort();
    if (this.worker) await this.worker.close();
    if (this.connection) this.connection.disconnect();
  }
}
