import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import type { DomainEvent } from '@nodus/contracts';

import { isWorkersDisabled } from '../../../core/redis/bullmq-helpers.js';
import { createRedisClient } from '../../../core/redis/redis-connection.js';
import { RegistryFormulaRecalcHandler } from './registry-formula-recalc.handler.js';

/** Очередь фонового массового пересчёта формул реестров (#1431; без двоеточий, урок #150). */
export const REGISTRY_FORMULA_RECALC_QUEUE = 'registry-formula-recalc';
export const REGISTRY_FORMULA_RECALC_PREFIX = 'nodus';

export interface RegistryFormulaRecalcJobData {
  event: DomainEvent<Record<string, unknown>>;
}

/**
 * Продюсер очереди пересчёта формул реестров (#1431):
 * выносит тяжёлые массовые циклы (ВПР `registry_lookup`, смена формулы колонки
 * или контекстного источника) из `EventDispatcher` в BullMQ.
 */
@Injectable()
export class RegistryFormulaRecalcQueue implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(RegistryFormulaRecalcQueue.name);
  private connection?: Redis;
  private queue?: Queue<RegistryFormulaRecalcJobData>;

  onModuleInit(): void {
    const url = process.env.REDIS_URL;
    if (!url) return;
    this.connection = createRedisClient(url, 'api:bull:registry-formula-recalc', {
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
    });
    this.queue = new Queue<RegistryFormulaRecalcJobData>(REGISTRY_FORMULA_RECALC_QUEUE, {
      connection: this.connection,
      prefix: REGISTRY_FORMULA_RECALC_PREFIX,
    });
  }

  /** Инициализирована ли очередь (в unit-тестах без Redis возвращает `false`). */
  isReady(): boolean {
    return this.queue !== undefined;
  }

  /** Ставит фоновый пересчёт формул реестра в BullMQ с идемпотентным `jobId`. */
  async enqueue(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!this.queue) throw new Error('Очередь пересчёта формул реестров не инициализирована');
    const safeJobId = `reg_formula_${event.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
    try {
      await this.queue.add(
        'recalc',
        { event },
        {
          jobId: safeJobId,
          attempts: 3,
          backoff: { type: 'exponential', delay: 2_000 },
          removeOnComplete: 100,
          removeOnFail: 200,
        },
      );
    } catch (error) {
      this.log.warn(
        `Не удалось поставить пересчёт формул реестров ${event.id} в BullMQ: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      throw Object.assign(
        new Error('Очередь пересчёта формул реестров недоступна', { cause: error }),
        { retryForever: true },
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue?.close();
    this.connection?.disconnect();
  }
}

/**
 * Фоновый воркер массового пересчёта формул реестров (#1431):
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
