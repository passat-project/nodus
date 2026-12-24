import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import { isWorkersDisabled } from '../../core/redis/bullmq-helpers.js';
import { createRedisClient } from '../../core/redis/redis-connection.js';
import { ListExportService } from './list-export.service.js';
import { VIEWS_EXPORT_QUEUE, VIEWS_EXPORT_QUEUE_PREFIX } from './views-export.queue.js';

/**
 * In-process BullMQ-воркер выгрузки списков (#435, паттерн letter-body-pdf):
 * потоковая запись CSV во временный файл с `concurrency: 2` и `lockDuration: 120_000`.
 * Транзиентный сбой — ретраи очереди; перманентные 4xx (`UnrecoverableError`) и
 * исчерпанные попытки сразу переводят статус в `failed` (стабильная фраза в UI).
 */
@Injectable()
export class ViewsExportWorker implements OnModuleInit, OnModuleDestroy {
  private connection?: Redis;
  private worker?: Worker<{ exportId: string }>;

  constructor(
    private readonly service: ListExportService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(ViewsExportWorker.name);
  }

  async onModuleInit(): Promise<void> {
    // В обслуживающих CLI (`NODUS_WORKERS_DISABLED=1`) воркер не поднимаем (#1264).
    if (isWorkersDisabled()) return;
    const url = process.env.REDIS_URL;
    if (!url) throw new Error('REDIS_URL не задан');
    // Обработчик error без heartbeat: соединение занято блокирующими командами воркера.
    this.connection = createRedisClient(
      url,
      'api:bull:views-export:worker',
      { maxRetriesPerRequest: null },
      { heartbeat: false },
    );
    this.worker = new Worker<{ exportId: string }>(
      VIEWS_EXPORT_QUEUE,
      async (job) => {
        await this.service.run(job.data.exportId);
      },
      {
        connection: this.connection,
        concurrency: 2,
        lockDuration: 120_000,
        prefix: VIEWS_EXPORT_QUEUE_PREFIX,
      },
    );
    this.worker.on('failed', (job, error) => {
      this.logger.warn(
        { exportId: job?.data.exportId, attempts: job?.attemptsMade, err: error },
        'Выгрузка списка не собрана (ретраи очереди)',
      );
      const isFinal =
        error instanceof UnrecoverableError ||
        (job !== undefined && job.attemptsMade >= (job.opts.attempts ?? 3));
      if (job && isFinal) {
        void this.service.markFailed(job.data.exportId);
      }
    });
    this.worker.on('error', (error) => {
      this.logger.warn({ err: error }, 'Ошибка воркера выгрузки списков');
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    this.connection?.disconnect();
  }
}
