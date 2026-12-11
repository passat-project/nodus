import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import { createRedisClient } from '../../core/redis/redis-connection.js';
import { readWebPushRuntimeConfig } from './web-push.service.js';

/** Очередь фоновой доставки Web Push: имя БЕЗ двоеточий (BullMQ, урок PR #157). */
export const WEB_PUSH_QUEUE = 'notification-web-push';
export const WEB_PUSH_QUEUE_PREFIX = 'nodus';

export interface WebPushJobData {
  notificationId: string;
  attempt: number;
}

/**
 * Продюсер фоновой очереди Web Push (#1283, ADR-0064):
 * - выносит внешние HTTPS-запросы APNs/FCM из синхронного цикла `EventDispatcher` (защита от DoS);
 * - при `WEB_PUSH_ENABLED=false` (I11) не создаёт соединение с Redis и работает как no-op;
 * - постановка best-effort: сбой Redis не ломает живую WS-доставку уведомлений.
 */
@Injectable()
export class WebPushQueue implements OnModuleDestroy {
  private readonly connection: Redis | null = null;
  private readonly queue: Queue<WebPushJobData> | null = null;

  constructor(private readonly logger: PinoLogger) {
    this.logger.setContext(WebPushQueue.name);
    if (!readWebPushRuntimeConfig().enabled) return;
    const url = process.env.REDIS_URL;
    if (!url) return;
    this.connection = createRedisClient(url, 'api:bull:notification-web-push', {
      maxRetriesPerRequest: null,
    });
    this.queue = new Queue(WEB_PUSH_QUEUE, {
      connection: this.connection,
      prefix: WEB_PUSH_QUEUE_PREFIX,
    });
  }

  /** Возвращает `true`, если Web Push активен и очередь BullMQ инициализирована. */
  isConfigured(): boolean {
    return this.queue !== null;
  }

  /** Ставит задачу доставки Web Push в очередь (no-op при выключенном `WEB_PUSH_ENABLED`). */
  async enqueue(notificationId: string, attempt: number): Promise<void> {
    if (!this.queue) return;
    try {
      await this.queue.add(
        'deliver',
        { notificationId, attempt },
        {
          jobId: `wpush-${notificationId}-${attempt}`,
          attempts: 2,
          backoff: { type: 'exponential', delay: 3_000 },
          removeOnComplete: true,
          removeOnFail: 200,
        },
      );
    } catch (error) {
      this.logger.warn(
        { notificationId, err: error },
        'Постановка Web Push в очередь не удалась (не критично)',
      );
    }
  }

  /** Ставит пачку задач доставки Web Push одним вызовом `addBulk` (групповые чаты / массовые уведомления). */
  async enqueueBatch(notificationIds: readonly string[], attempt: number): Promise<void> {
    if (!this.queue || notificationIds.length === 0) return;
    try {
      await this.queue.addBulk(
        notificationIds.map((notificationId) => ({
          name: 'deliver',
          data: { notificationId, attempt },
          opts: {
            jobId: `wpush-${notificationId}-${attempt}`,
            attempts: 2,
            backoff: { type: 'exponential', delay: 3_000 },
            removeOnComplete: true,
            removeOnFail: 200,
          },
        })),
      );
    } catch (error) {
      this.logger.warn(
        { count: notificationIds.length, err: error },
        'Пакетная постановка Web Push в очередь не удалась (не критично)',
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue?.close();
    this.connection?.disconnect();
  }
}
