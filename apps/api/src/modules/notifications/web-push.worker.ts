import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import { isWorkersDisabled } from '../../core/redis/bullmq-helpers.js';
import { createRedisClient } from '../../core/redis/redis-connection.js';
import { NotificationsRepository } from './notifications.repository.js';
import { WEB_PUSH_QUEUE, WEB_PUSH_QUEUE_PREFIX, type WebPushJobData } from './web-push.queue.js';
import { WebPushService } from './web-push.service.js';

/**
 * In-process BullMQ-воркер доставки Web Push (#1283, ADR-0064):
 * - читает актуальную строку уведомления из БД (пропускает уже прочитанные/удалённые);
 * - запускается только при активном `WEB_PUSH_ENABLED=true` и включённых воркерах (I11).
 */
@Injectable()
export class WebPushWorker implements OnModuleInit, OnModuleDestroy {
  private connection: Redis | null = null;
  private worker?: Worker<WebPushJobData>;

  constructor(
    private readonly repo: NotificationsRepository,
    private readonly webPush: WebPushService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(WebPushWorker.name);
  }

  onModuleInit(): void {
    if (isWorkersDisabled() || !this.webPush.isConfigured()) return;
    const url = process.env.REDIS_URL;
    if (!url) throw new Error('REDIS_URL не задан');
    this.connection = createRedisClient(
      url,
      'api:bull:notification-web-push:worker',
      { maxRetriesPerRequest: null },
      { heartbeat: false },
    );
    this.worker = new Worker<WebPushJobData>(
      WEB_PUSH_QUEUE,
      async (job) => {
        await this.process(job.data.notificationId, job.data.attempt);
      },
      { connection: this.connection, concurrency: 5, prefix: WEB_PUSH_QUEUE_PREFIX },
    );
    this.worker.on('failed', (job, error) => {
      this.logger.warn(
        { notificationId: job?.data.notificationId, err: error },
        'Фоновая доставка Web Push не удалась',
      );
    });
  }

  /** Обрабатывает одну задачу доставки; публичный для unit-тестов без Redis. */
  async process(notificationId: string, attempt: number): Promise<'skipped' | 'processed'> {
    const row = await this.repo.findRaw(notificationId);
    if (!row || row.read_at) return 'skipped';
    await this.webPush.sendForNotification(row, attempt);
    return 'processed';
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    this.connection?.disconnect();
  }
}
