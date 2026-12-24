import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import { createRedisClient } from '../../core/redis/redis-connection.js';

/** Имя без двоеточий (BullMQ, урок #157); префикс nodus (конвенция). */
export const VIEWS_EXPORT_QUEUE = 'views-export';
export const VIEWS_EXPORT_QUEUE_PREFIX = 'nodus';

/**
 * Продюсер очереди выгрузки списков (#435): CSV больше csvSyncRows строк —
 * тяжёлая работа, только очередь (I7). Ошибка постановки пробрасывается в
 * `ListExportService.create`, чтобы сразу перевести запись в `failed` и вернуть 503
 * без зависания в вечном `queued` (повторный POST с `Idempotency-Key` не дублирует).
 */
@Injectable()
export class ViewsExportQueue implements OnModuleDestroy {
  private readonly connection: Redis;
  private readonly queue: Queue<{ exportId: string }>;

  constructor(private readonly logger: PinoLogger) {
    this.logger.setContext(ViewsExportQueue.name);
    const url = process.env.REDIS_URL;
    if (!url) throw new Error('REDIS_URL не задан');
    // Именованный клиент с обработчиком error и heartbeat (защита от Unhandled 'error' event).
    this.connection = createRedisClient(url, 'api:bull:views-export', {
      maxRetriesPerRequest: null,
    });
    this.queue = new Queue(VIEWS_EXPORT_QUEUE, {
      connection: this.connection,
      prefix: VIEWS_EXPORT_QUEUE_PREFIX,
    });
    this.queue.on('error', (error) => {
      this.logger.warn({ err: error }, 'Ошибка очереди выгрузки списков');
    });
  }

  /** jobId = views-export-<id> — идемпотентность: повторная постановка не
   * плодит дубли. Ошибка постановки пробрасывается вызывающему, чтобы не оставлять вечный `queued`. */
  async enqueue(exportId: string): Promise<void> {
    try {
      await this.queue.add(
        'build',
        { exportId },
        {
          jobId: `views-export-${exportId}`,
          attempts: 3,
          backoff: { type: 'exponential', delay: 30_000 },
          removeOnComplete: 100,
          removeOnFail: 500,
        },
      );
    } catch (error) {
      this.logger.warn({ exportId, err: error }, 'Постановка выгрузки в очередь не удалась');
      throw error;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue.close();
    this.connection.disconnect();
  }
}
