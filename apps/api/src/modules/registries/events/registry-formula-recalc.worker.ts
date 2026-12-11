import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Worker } from 'bullmq';
import { Redis } from 'ioredis';

import { isWorkersDisabled } from '../../../core/redis/bullmq-helpers.js';
import { createRedisClient } from '../../../core/redis/redis-connection.js';
import { RegistryFormulaRecalcHandler } from './registry-formula-recalc.handler.js';
import {
  REGISTRY_FORMULA_RECALC_PREFIX,
  REGISTRY_FORMULA_RECALC_QUEUE,
  type RegistryFormulaRecalcJobData,
} from './registry-formula-recalc.queue.js';

/**
 * Фоновый воркер массового пересчёта формул реестров (#1431):
 * вынесен в отдельный файл от `RegistryFormulaRecalcQueue`, чтобы граф ESM-импортов
 * оставался ацикличным (`worker → handler → queue`).
 * `concurrency: 1` исключает перегрузку пула БД и блокировки строк при каскадах ВПР.
 */
@Injectable()
export class RegistryFormulaRecalcWorker implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(RegistryFormulaRecalcWorker.name);
  private connection?: Redis;
  private worker?: Worker<RegistryFormulaRecalcJobData>;

  constructor(private readonly handler: RegistryFormulaRecalcHandler) {}

  onModuleInit(): void {
    if (isWorkersDisabled()) return;
    const url = process.env.REDIS_URL;
    if (!url) return;
    this.connection = createRedisClient(
      url,
      'api:bull:registry-formula-recalc:worker',
      { maxRetriesPerRequest: null },
      { heartbeat: false },
    );
    this.worker = new Worker<RegistryFormulaRecalcJobData>(
      REGISTRY_FORMULA_RECALC_QUEUE,
      async (job) => this.handler.processRecalc(job.data.event),
      { connection: this.connection, prefix: REGISTRY_FORMULA_RECALC_PREFIX, concurrency: 1 },
    );
    this.worker.on('failed', (job, error) => {
      this.log.warn(
        `Фоновый пересчёт формул реестра (${job?.id ?? 'unknown'}) упал: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    });
    this.worker.on('error', (error) => {
      this.log.warn(
        `Ошибка воркера пересчёта формул реестров: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    this.connection?.disconnect();
  }
}
