import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import { isWorkersDisabled } from '../../../core/redis/bullmq-helpers.js';
import { createRedisClient } from '../../../core/redis/redis-connection.js';
import type { PressCategory } from '../../../core/ports/workflow-press-host.port.js';
import { isTransientRedisError } from '../rules/workflow-rules.queue.js';

export const PRESS_MAINTENANCE_QUEUE = 'workflows-press-sync';
const PREFIX = 'nodus';

export type PressMaintenanceJobData =
  | { kind: 'user_deactivated'; userId: string }
  | { kind: 'workflow_published'; workflowId: string; category: PressCategory };

/**
 * Фоновая BullMQ-очередь массовых операций над раундами сбора отметок:
 * выносит массовые проходы по записям из `UserDeactivatedPressHandler` и
 * `WorkflowPublishedPressHandler` за пределы синхронного цикла `EventDispatcher`.
 * Продюсер fail-fast (`enableOfflineQueue: false`, `maxRetriesPerRequest: 1`) с
 * пометкой `retryForever: true` на транзиентные сбои Redis; воркер держит своё соединение.
 */
@Injectable()
export class PressMaintenanceJob implements OnModuleInit, OnModuleDestroy {
  private connection?: Redis;
  private workerConnection?: Redis;
  private queue?: Queue<PressMaintenanceJobData>;
  private worker?: Worker<PressMaintenanceJobData>;

  constructor(
    private readonly moduleRef: ModuleRef,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(PressMaintenanceJob.name);
  }

  onModuleInit(): void {
    if (isWorkersDisabled()) return;
    const url = process.env.REDIS_URL;
    if (!url) throw new Error('REDIS_URL не задан');
    try {
      this.connection = createRedisClient(url, 'api:bull:press-sync', {
        enableOfflineQueue: false,
        maxRetriesPerRequest: 1,
      });
      this.queue = new Queue<PressMaintenanceJobData>(PRESS_MAINTENANCE_QUEUE, {
        connection: this.connection,
        prefix: PREFIX,
      });
      this.queue.on('error', (error) => {
        this.logger.warn({ err: error }, 'Ошибка очереди обслуживания сборов отметок');
      });
      this.workerConnection = createRedisClient(
        url,
        'api:bull:press-sync:worker',
        { maxRetriesPerRequest: null, enableOfflineQueue: true },
        { heartbeat: false },
      );
      this.worker = new Worker<PressMaintenanceJobData>(
        PRESS_MAINTENANCE_QUEUE,
        async (job) => this.run(job.data),
        {
          connection: this.workerConnection,
          prefix: PREFIX,
          concurrency: 1,
        },
      );
      this.worker.on('failed', (job, error) =>
        this.logger.warn(
          { err: error, attempt: job?.attemptsMade, jobId: job?.id },
          'Фоновая задача обслуживания сборов отметок упала',
        ),
      );
      this.worker.on('error', (error) => {
        this.logger.warn({ err: error }, 'Ошибка воркера обслуживания сборов отметок');
      });
    } catch (error) {
      void this.onModuleDestroy();
      throw error;
    }
  }

  /** Доступна ли очередь для фоновой постановки (false в CLI/тестах без воркеров). */
  get isReady(): boolean {
    return this.queue !== undefined;
  }

  /** Ставит массовый обход раундов деактивированного сотрудника в BullMQ. */
  async enqueueUserDeactivated(userId: string, eventId: string): Promise<void> {
    if (!this.queue) return;
    await this.addOrRetryForever(
      'user_deactivated',
      { kind: 'user_deactivated', userId },
      `deact__${userId}__${eventId}`,
    );
  }

  /** Ставит запуск раундов для записей опубликованного маршрута в BullMQ. */
  async enqueueWorkflowPublished(
    workflowId: string,
    category: PressCategory,
    eventId: string,
  ): Promise<void> {
    if (!this.queue) return;
    await this.addOrRetryForever(
      'workflow_published',
      { kind: 'workflow_published', workflowId, category },
      `pub__${workflowId}__${eventId}`,
    );
  }

  /** Добавляет задачу в очередь, помечая транзиентные ошибки Redis флагом `retryForever`. */
  private async addOrRetryForever(
    name: string,
    data: PressMaintenanceJobData,
    jobId: string,
  ): Promise<void> {
    try {
      await this.queue!.add(name, data, {
        jobId,
        attempts: 5,
        backoff: { type: 'exponential', delay: 3_000 },
        removeOnComplete: 50,
        removeOnFail: 100,
      });
    } catch (error) {
      if (!isTransientRedisError(error, this.connection?.status)) throw error;
      this.logger.warn({ err: error, jobId }, 'Очередь сборов недоступна — outbox повторит позже');
      throw Object.assign(
        new Error('Очередь обслуживания сборов недоступна — ждём восстановления Redis', {
          cause: error,
        }),
        { retryForever: true },
      );
    }
  }

  /** Выполняет одну задачу очереди (делегирует обработчикам-владельцам логики). */
  async run(data: PressMaintenanceJobData): Promise<void> {
    // Динамический импорт разрывает циклический граф ESM (handlers → PressMaintenanceJob).
    if (data.kind === 'user_deactivated') {
      const { UserDeactivatedPressHandler } = await import('./user-deactivated-press.handler.js');
      const handler = this.moduleRef.get(UserDeactivatedPressHandler, { strict: false });
      await handler.processUserDeactivated(data.userId);
      return;
    }
    const { WorkflowPublishedPressHandler } = await import('./workflow-published-press.handler.js');
    const handler = this.moduleRef.get(WorkflowPublishedPressHandler, { strict: false });
    await handler.processWorkflowPublished(data.workflowId, data.category);
  }

  async onModuleDestroy(): Promise<void> {
    const worker = this.worker;
    const workerConn = this.workerConnection;
    const queue = this.queue;
    const conn = this.connection;
    this.worker = undefined;
    this.workerConnection = undefined;
    this.queue = undefined;
    this.connection = undefined;
    try {
      await Promise.allSettled([worker?.close(), queue?.close()]);
    } finally {
      workerConn?.disconnect();
      conn?.disconnect();
    }
  }
}
