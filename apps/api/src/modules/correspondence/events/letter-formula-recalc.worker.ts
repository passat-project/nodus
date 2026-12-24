import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import { isWorkersDisabled } from '../../../core/redis/bullmq-helpers.js';
import { createRedisClient } from '../../../core/redis/redis-connection.js';
import { LetterFormulaRegistryRunner } from './letter-formula-registry.handler.js';
import {
  LETTER_FORMULA_RECALC_PREFIX,
  LETTER_FORMULA_RECALC_QUEUE,
  type LetterFormulaRecalcJobData,
} from './letter-formula-recalc.queue.js';

/**
 * Фоновый воркер массового пересчёта формул писем (`concurrency: 1`):
 * разгружает `EventDispatcher` и защищает пул БД от параллельных тяжёлых волн.
 */
@Injectable()
export class LetterFormulaRecalcWorker implements OnModuleInit, OnModuleDestroy {
  private connection?: Redis;
  private worker?: Worker<LetterFormulaRecalcJobData>;

  constructor(
    private readonly runner: LetterFormulaRegistryRunner,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(LetterFormulaRecalcWorker.name);
  }

  onModuleInit(): void {
    if (isWorkersDisabled()) return;
    const url = process.env.REDIS_URL;
    if (!url) return;
    this.connection = createRedisClient(
      url,
      'api:bull:letter-formula-recalc:worker',
      { maxRetriesPerRequest: null },
      { heartbeat: false },
    );
    this.worker = new Worker<LetterFormulaRecalcJobData>(
      LETTER_FORMULA_RECALC_QUEUE,
      async (job) => this.runner.processQueuedEvent(job.data.event),
      { connection: this.connection, prefix: LETTER_FORMULA_RECALC_PREFIX, concurrency: 1 },
    );
    this.worker.on('failed', (job, error) => {
      this.logger.warn(
        { jobId: job?.id, err: error },
        'Фоновый пересчёт формул писем завершился с ошибкой',
      );
    });
    this.worker.on('error', (error) => {
      this.logger.warn({ err: error }, 'Ошибка воркера пересчёта формул писем');
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    this.connection?.disconnect();
  }
}
