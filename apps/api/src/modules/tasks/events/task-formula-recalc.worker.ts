import { Injectable, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { CUSTOM_FIELD_EVENTS } from '@nodus/contracts';
import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import { isWorkersDisabled } from '../../../core/redis/bullmq-helpers.js';
import { createRedisClient } from '../../../core/redis/redis-connection.js';
import { TaskFormulaDefinitionHandler } from './formula-recalc.handler.js';
import { TaskFormulaRegistryRunner } from './formula-registry-source.handler.js';
import {
  TASK_FORMULA_RECALC_PREFIX,
  TASK_FORMULA_RECALC_QUEUE,
  type TaskFormulaRecalcJobData,
} from './task-formula-recalc.queue.js';

/**
 * Фоновый воркер массового пересчёта формул задач (#1431):
 * вынесен в отдельный файл от `TaskFormulaRecalcQueue`, чтобы граф ESM-импортов
 * оставался ацикличным (`worker → handler → queue`).
 * `concurrency: 1` защищает пул БД от параллельных тяжёлых волн пересчёта.
 */
@Injectable()
export class TaskFormulaRecalcWorker implements OnModuleInit, OnModuleDestroy {
  private connection?: Redis;
  private worker?: Worker<TaskFormulaRecalcJobData>;

  constructor(
    private readonly handler: TaskFormulaDefinitionHandler,
    private readonly logger: PinoLogger,
    @Optional() private readonly registryRunner?: TaskFormulaRegistryRunner,
  ) {
    this.logger.setContext(TaskFormulaRecalcWorker.name);
  }

  onModuleInit(): void {
    if (isWorkersDisabled()) return;
    const url = process.env.REDIS_URL;
    if (!url) return;
    this.connection = createRedisClient(
      url,
      'api:bull:task-formula-recalc:worker',
      { maxRetriesPerRequest: null },
      { heartbeat: false },
    );
    this.worker = new Worker<TaskFormulaRecalcJobData>(
      TASK_FORMULA_RECALC_QUEUE,
      async (job) => {
        if (job.data.event.type === CUSTOM_FIELD_EVENTS.DEFINITION_CHANGED) {
          await this.handler.processEvent(job.data.event);
          return;
        }
        await this.registryRunner?.processQueuedEvent(job.data.event);
      },
      { connection: this.connection, prefix: TASK_FORMULA_RECALC_PREFIX, concurrency: 1 },
    );
    this.worker.on('failed', (job, error) => {
      this.logger.warn(
        { jobId: job?.id, err: error },
        'Фоновый массовый пересчёт формул задач завершился с ошибкой',
      );
    });
    this.worker.on('error', (error) => {
      this.logger.warn({ err: error }, 'Ошибка воркера массового пересчёта формул задач');
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    this.connection?.disconnect();
  }
}
