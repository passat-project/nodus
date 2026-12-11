import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';
import type { DomainEvent } from '@nodus/contracts';

import { isWorkersDisabled } from '../../../core/redis/bullmq-helpers.js';
import { createRedisClient } from '../../../core/redis/redis-connection.js';
import { TaskFormulaDefinitionHandler } from './formula-recalc.handler.js';

/** Очередь фонового массового пересчёта формул задач (#1431; без двоеточий, урок #150). */
export const TASK_FORMULA_RECALC_QUEUE = 'task-formula-recalc';
export const TASK_FORMULA_RECALC_PREFIX = 'nodus';

export interface TaskFormulaRecalcJobData {
  event: DomainEvent<Record<string, unknown>>;
}

/**
 * Продюсер очереди массового пересчёта формул задач (#1431):
 * разгружает `EventDispatcher` при смене `defaultFormula`, переменной компании
 * или привязок атрибута — сотни/тысячи задач пересчитываются фоновым воркером
 * без блокировки уведомлений, индекса поиска и правил автоматизации.
 */
@Injectable()
export class TaskFormulaRecalcQueue implements OnModuleInit, OnModuleDestroy {
  private connection?: Redis;
  private queue?: Queue<TaskFormulaRecalcJobData>;

  constructor(private readonly logger: PinoLogger) {
    this.logger.setContext(TaskFormulaRecalcQueue.name);
  }

  onModuleInit(): void {
    const url = process.env.REDIS_URL;
    if (!url) return;
    this.connection = createRedisClient(url, 'api:bull:task-formula-recalc', {
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
    });
    this.queue = new Queue<TaskFormulaRecalcJobData>(TASK_FORMULA_RECALC_QUEUE, {
      connection: this.connection,
      prefix: TASK_FORMULA_RECALC_PREFIX,
    });
  }

  /** Инициализирована ли очередь (в unit-тестах без Redis возвращает `false`). */
  isReady(): boolean {
    return this.queue !== undefined;
  }

  /** Ставит массовый пересчёт формул задач в BullMQ с идемпотентным `jobId`. */
  async enqueue(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!this.queue) throw new Error('Очередь пересчёта формул задач не инициализирована');
    const safeJobId = `task_formula_${event.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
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
      this.logger.warn(
        { eventId: event.id, err: error },
        'Не удалось поставить массовый пересчёт формул задач в BullMQ',
      );
      throw Object.assign(
        new Error('Очередь пересчёта формул задач недоступна', { cause: error }),
        {
          retryForever: true,
        },
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue?.close();
    this.connection?.disconnect();
  }
}

/**
 * Фоновый воркер массового пересчёта формул задач (#1431):
 * `concurrency: 1` защищает пул БД от параллельных тяжёлых волн пересчёта.
 */
@Injectable()
export class TaskFormulaRecalcWorker implements OnModuleInit, OnModuleDestroy {
  private connection?: Redis;
  private worker?: Worker<TaskFormulaRecalcJobData>;

  constructor(
    private readonly handler: TaskFormulaDefinitionHandler,
    private readonly logger: PinoLogger,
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
      async (job) => this.handler.processEvent(job.data.event),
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
