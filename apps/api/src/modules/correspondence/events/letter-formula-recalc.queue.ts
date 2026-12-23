import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';
import type { DomainEvent } from '@nodus/contracts';

import { isWorkersDisabled } from '../../../core/redis/bullmq-helpers.js';
import { createRedisClient } from '../../../core/redis/redis-connection.js';

/** Очередь фонового массового пересчёта формул корреспонденции (без двоеточий). */
export const LETTER_FORMULA_RECALC_QUEUE = 'letter-formula-recalc';
export const LETTER_FORMULA_RECALC_PREFIX = 'nodus';

export interface LetterFormulaRecalcJobData {
  event: DomainEvent<Record<string, unknown>>;
}

/**
 * Продюсер очереди массового пересчёта формул писем:
 * выносит волны пересчёта при смене доступа реестров, типов задач или видимости
 * из `EventDispatcher` в BullMQ с `concurrency: 1`.
 */
@Injectable()
export class LetterFormulaRecalcQueue implements OnModuleInit, OnModuleDestroy {
  private connection?: Redis;
  private queue?: Queue<LetterFormulaRecalcJobData>;

  constructor(private readonly logger: PinoLogger) {
    this.logger.setContext(LetterFormulaRecalcQueue.name);
  }

  onModuleInit(): void {
    if (isWorkersDisabled()) return;
    const url = process.env.REDIS_URL;
    if (!url) return;
    this.connection = createRedisClient(url, 'api:bull:letter-formula-recalc', {
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
    });
    this.queue = new Queue<LetterFormulaRecalcJobData>(LETTER_FORMULA_RECALC_QUEUE, {
      connection: this.connection,
      prefix: LETTER_FORMULA_RECALC_PREFIX,
    });
  }

  /** Инициализирована ли очередь (в unit-тестах и без Redis возвращает `false`). */
  isReady(): boolean {
    return this.queue !== undefined;
  }

  /** Ставит фоновый пересчёт формул писем в BullMQ с идемпотентным `jobId`. */
  async enqueue(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!this.queue) throw new Error('Очередь пересчёта формул писем не инициализирована');
    const safeJobId = `letter_formula_${event.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
    const serializableEvent: DomainEvent<Record<string, unknown>> = {
      id: event.id,
      type: event.type,
      aggregateType: event.aggregateType,
      aggregateId: event.aggregateId,
      actorId: event.actorId,
      payload: event.payload,
      createdAt:
        (event.createdAt as unknown) instanceof Date
          ? (event.createdAt as unknown as Date).toISOString()
          : String(event.createdAt),
    };
    try {
      await this.queue.add(
        'recalc',
        { event: serializableEvent },
        {
          jobId: safeJobId,
          attempts: 3,
          backoff: { type: 'exponential', delay: 2_000 },
          removeOnComplete: 100,
          removeOnFail: 200,
        },
      );
    } catch (error) {
      this.logger.warn(
        { eventId: event.id, err: error },
        'Не удалось поставить пересчёт формул писем в BullMQ',
      );
      throw Object.assign(
        new Error('Очередь пересчёта формул писем недоступна', { cause: error }),
        { retryForever: true },
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue?.close();
    this.connection?.disconnect();
  }
}
