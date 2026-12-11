import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import type { DomainEvent } from '@nodus/contracts';

import { createRedisClient } from '../../../core/redis/redis-connection.js';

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
