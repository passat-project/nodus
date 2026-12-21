import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';

import { isWorkersDisabled } from '../../../core/redis/bullmq-helpers.js';
import { createRedisClient } from '../../../core/redis/redis-connection.js';
import { PinoLogger } from 'nestjs-pino';

import { DERIVATIVES_CONFIG, type DerivativesConfig } from './derivatives.config.js';
import { DERIVATIVES_QUEUE, DERIVATIVES_QUEUE_PREFIX } from './derivatives.queue.js';
import { DerivativesService } from './derivatives.service.js';

/**
 * In-process BullMQ-воркер производных (#139, паттерн thumbnail #150):
 * тяжёлая конвертация живёт в очереди, не в HTTP. Concurrency 1 —
 * LibreOffice в Gotenberg тяжёл, очередь не рвёт общий хост. Ошибка —
 * статус failed + ретраи очереди (attempts 3); производная опциональна:
 * лента и просмотр живут без неё.
 */
@Injectable()
export class DerivativesWorker implements OnModuleInit, OnModuleDestroy {
  private connection?: Redis;
  private worker?: Worker<{ fileId: string; version: number }>;

  constructor(
    private readonly service: DerivativesService,
    @Inject(DERIVATIVES_CONFIG) private readonly config: DerivativesConfig,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(DerivativesWorker.name);
  }

  onModuleInit(): void {
    // Без Gotenberg (или в CLI-процессе) воркер не поднимаем: иначе он выедал бы очередь впустую (#1264).
    if (isWorkersDisabled() || !this.config.gotenbergUrl) return;
    const url = process.env.REDIS_URL;
    if (!url) throw new Error('REDIS_URL не задан');
    this.connection = createRedisClient(
      url,
      'api:bull:derivatives:worker',
      { maxRetriesPerRequest: null },
      { heartbeat: false },
    );
    this.worker = new Worker<{ fileId: string; version: number }>(
      DERIVATIVES_QUEUE,
      async (job) => {
        await this.service.generatePdf(job.data.fileId, job.data.version);
      },
      {
        connection: this.connection,
        concurrency: 1,
        prefix: DERIVATIVES_QUEUE_PREFIX,
        // Таймаут Gotenberg — 60 с; 120 с исключает ложный stalled-перезапуск на тяжёлых документах (#1709).
        lockDuration: 120_000,
      },
    );
    this.worker.on('error', (error) => {
      this.logger.warn({ err: error }, 'Ошибка соединения воркера PDF-производных');
    });
    this.worker.on('failed', (job, error) => {
      this.logger.warn(
        {
          fileId: job?.data.fileId,
          version: job?.data.version,
          attempts: job?.attemptsMade,
          err: error,
        },
        'PDF-производная не сгенерирована (опционально — просмотр живёт на ONLYOFFICE)',
      );
      const isUnrecoverable =
        error instanceof UnrecoverableError ||
        (error instanceof Error && error.name === 'UnrecoverableError');
      // Ретраи исчерпаны или задача признана невосстановимой (stalled) — фиксируем failed (#1709).
      if (job && (job.attemptsMade >= (job.opts.attempts ?? 3) || isUnrecoverable)) {
        void this.service.markFailed(job.data.fileId, job.data.version, error);
      }
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    this.connection?.disconnect();
  }
}
