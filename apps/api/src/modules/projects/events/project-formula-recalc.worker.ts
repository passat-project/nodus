import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import { isWorkersDisabled } from '../../../core/redis/bullmq-helpers.js';
import { createRedisClient } from '../../../core/redis/redis-connection.js';
import { ProjectFormulaRegistryRunner } from './formula-registry-source.handler.js';
import {
  PROJECT_FORMULA_RECALC_PREFIX,
  PROJECT_FORMULA_RECALC_QUEUE,
  type ProjectFormulaRecalcJobData,
} from './project-formula-recalc.queue.js';

/**
 * Фоновый воркер массового пересчёта формул проектов и папок (`concurrency: 1`):
 * разгружает `EventDispatcher` и защищает пул БД от параллельных тяжёлых волн.
 */
@Injectable()
export class ProjectFormulaRecalcWorker implements OnModuleInit, OnModuleDestroy {
  private connection?: Redis;
  private worker?: Worker<ProjectFormulaRecalcJobData>;

  constructor(
    private readonly runner: ProjectFormulaRegistryRunner,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(ProjectFormulaRecalcWorker.name);
  }

  onModuleInit(): void {
    if (isWorkersDisabled()) return;
    const url = process.env.REDIS_URL;
    if (!url) return;
    this.connection = createRedisClient(
      url,
      'api:bull:project-formula-recalc:worker',
      { maxRetriesPerRequest: null },
      { heartbeat: false },
    );
    this.worker = new Worker<ProjectFormulaRecalcJobData>(
      PROJECT_FORMULA_RECALC_QUEUE,
      async (job) => this.runner.processQueuedEvent(job.data.event),
      { connection: this.connection, prefix: PROJECT_FORMULA_RECALC_PREFIX, concurrency: 1 },
    );
    this.worker.on('failed', (job, error) => {
      this.logger.warn(
        { jobId: job?.id, err: error },
        'Фоновый пересчёт формул проектов завершился с ошибкой',
      );
    });
    this.worker.on('error', (error) => {
      this.logger.warn({ err: error }, 'Ошибка воркера пересчёта формул проектов');
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    this.connection?.disconnect();
  }
}
