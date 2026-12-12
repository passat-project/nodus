import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import { isWorkersDisabled } from '../../../core/redis/bullmq-helpers.js';
import { createRedisClient } from '../../../core/redis/redis-connection.js';
import { FilesTrashPurgeSweeper } from './files-trash-purge.sweeper.js';

/** Имя очереди без двоеточий (BullMQ, урок #157). */
export const TRASH_PURGE_QUEUE = 'files-trash-purge';
export const TRASH_PURGE_PREFIX = 'nodus';
export const TRASH_PURGE_SCHEDULER_ID = 'files-trash-purge-daily';

const DAY_MS = 24 * 3_600_000;

/**
 * Repeatable-джоб BullMQ ежедневной очистки 30-дневной корзины файлов (#1238).
 * Паттерн идентичен `StaleMultipartUploadsJob`: upsert по стабильному id,
 * в тестовой среде с `DISABLE_WORKERS=1` не стартует.
 */
@Injectable()
export class FilesTrashPurgeJob implements OnModuleInit, OnModuleDestroy {
  private readonly connection: Redis;
  private readonly queue: Queue<Record<string, never>>;
  private workerConnection?: Redis;
  private worker?: Worker<Record<string, never>>;

  constructor(
    private readonly sweeper: FilesTrashPurgeSweeper,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(FilesTrashPurgeJob.name);
    const url = process.env.REDIS_URL;
    if (!url) throw new Error('REDIS_URL не задан');
    this.connection = createRedisClient(url, 'api:bull:trash-purge', {
      maxRetriesPerRequest: null,
    });
    this.queue = new Queue(TRASH_PURGE_QUEUE, {
      connection: this.connection,
      prefix: TRASH_PURGE_PREFIX,
    });
  }

  async onModuleInit(): Promise<void> {
    if (isWorkersDisabled()) return;
    await this.queue.upsertJobScheduler(
      TRASH_PURGE_SCHEDULER_ID,
      { every: DAY_MS },
      { name: 'sweep', data: {}, opts: { removeOnComplete: 10, removeOnFail: 50 } },
    );
    const url = process.env.REDIS_URL!;
    this.workerConnection = createRedisClient(
      url,
      'api:bull:trash-purge:worker',
      { maxRetriesPerRequest: null },
      { heartbeat: false },
    );
    this.worker = new Worker<Record<string, never>>(
      TRASH_PURGE_QUEUE,
      async () => {
        await this.sweeper.sweepOnce();
      },
      {
        connection: this.workerConnection,
        prefix: TRASH_PURGE_PREFIX,
        concurrency: 1,
      },
    );
    this.worker.on('error', (error) => {
      this.logger.warn({ err: error }, 'Ошибка соединения воркера очистки корзины файлов');
    });
    this.worker.on('failed', (_job, error) => {
      this.logger.warn({ err: error }, 'Очистка корзины файлов завершилась ошибкой');
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    this.workerConnection?.disconnect();
    await this.queue.close();
    this.connection.disconnect();
  }
}
