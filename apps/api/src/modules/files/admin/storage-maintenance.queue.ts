import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import { isWorkersDisabled, prepareJobIdForEnqueue } from '../../../core/redis/bullmq-helpers.js';
import { createRedisClient } from '../../../core/redis/redis-connection.js';
import { StorageIndexService } from './storage-index.service.js';

/** Имя очереди обслуживания индекса хранилища без двоеточий (BullMQ, #1709). */
export const STORAGE_MAINTENANCE_QUEUE = 'files-storage-maintenance';
export const STORAGE_MAINTENANCE_PREFIX = 'nodus';
export const STORAGE_REINDEX_SCHEDULER_ID = 'files-storage-reindex-6h';

const SIX_HOURS_MS = 6 * 3_600_000;
/** Trailing-edge debounce для сглаживания серии событий смены приватности (#1709). */
const REINDEX_ALL_DEBOUNCE_MS = 5_000;
const REINDEX_ALL_JOB_ID = 'storage-reindex-all';
const REINDEX_ALL_RERUN_JOB_ID = 'storage-reindex-all-rerun';

export type StorageMaintenanceJobData =
  { kind: 'reindex-all' } | { kind: 'reindex-files'; fileIds: string[] };

/**
 * Фоновая BullMQ-очередь и воркер обслуживания `file_usage_index` (#1709):
 * - дедуплицирует частые запросы на полную переиндексацию с trailing-edge debounce и слотом rerun;
 * - выполняет точечную переиндексацию `fileIds` без блокировки `EventDispatcher` и HTTP;
 * - раз в 6 часов проводит фоновую сверку индекса для устранения возможного дрейфа.
 */
@Injectable()
export class StorageMaintenanceQueue implements OnModuleInit, OnModuleDestroy {
  private readonly connection: Redis;
  private readonly queue: Queue<StorageMaintenanceJobData>;
  private workerConnection?: Redis;
  private worker?: Worker<StorageMaintenanceJobData>;

  constructor(
    private readonly indexService: StorageIndexService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(StorageMaintenanceQueue.name);
    const url = process.env.REDIS_URL;
    if (!url) throw new Error('REDIS_URL не задан');
    // Продюсер fail-fast (без бесконечной offline-очереди), чтобы сбой Redis не вешал EventDispatcher/HTTP.
    this.connection = createRedisClient(url, 'api:bull:storage-maintenance', {
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    });
    this.queue = new Queue<StorageMaintenanceJobData>(STORAGE_MAINTENANCE_QUEUE, {
      connection: this.connection,
      prefix: STORAGE_MAINTENANCE_PREFIX,
    });
    if (typeof this.queue.on === 'function') {
      this.queue.on('error', (err) => {
        this.logger.warn({ err }, 'Ошибка Redis-соединения очереди обслуживания индекса хранилища');
      });
    }
  }

  async onModuleInit(): Promise<void> {
    if (isWorkersDisabled()) return;
    try {
      await this.queue.upsertJobScheduler(
        STORAGE_REINDEX_SCHEDULER_ID,
        { every: SIX_HOURS_MS },
        {
          name: 'reindex-all',
          data: { kind: 'reindex-all' },
          opts: { removeOnComplete: 10, removeOnFail: 50 },
        },
      );
    } catch (err) {
      this.logger.warn(
        { err },
        'Не удалось зарегистрировать 6-часовой планировщик индекса хранилища при старте',
      );
    }
    const url = process.env.REDIS_URL!;
    this.workerConnection = createRedisClient(
      url,
      'api:bull:storage-maintenance:worker',
      { maxRetriesPerRequest: null },
      { heartbeat: false },
    );
    this.worker = new Worker<StorageMaintenanceJobData>(
      STORAGE_MAINTENANCE_QUEUE,
      async (job) => {
        if (job.data.kind === 'reindex-files') {
          await this.indexService.reindexFileIds(job.data.fileIds);
          return;
        }
        await this.indexService.reindexAll({ silentIfBusy: true });
      },
      {
        connection: this.workerConnection,
        prefix: STORAGE_MAINTENANCE_PREFIX,
        concurrency: 1,
        // Переиндексация крупного хранилища защищена heartbeat-локом и расширенным lockDuration.
        lockDuration: 180_000,
      },
    );
    this.worker.on('error', (err) => {
      this.logger.warn({ err }, 'Ошибка соединения воркера обслуживания индекса хранилища');
    });
    this.worker.on('failed', (job, err) => {
      this.logger.warn(
        { jobId: job?.id, kind: job?.data?.kind, err },
        'Фоновая задача обслуживания индекса хранилища завершилась ошибкой',
      );
    });
  }

  /**
   * Ставит дедуплицированную фоновую полную переиндексацию `file_usage_index`:
   * - применяет trailing-edge debounce 5 с, чтобы сгладить серии событий;
   * - при активной задаче планирует отложенный `rerunJobId`, чтобы не терять правки приватности;
   * - возвращает `false`, если Redis недоступен (для ретрая в `EventDispatcher`).
   */
  async enqueueReindexAll(): Promise<boolean> {
    if (this.connection.status && this.connection.status !== 'ready') {
      this.logger.warn(
        { status: this.connection.status },
        'Пропуск постановки переиндексации хранилища: Redis не готов',
      );
      return false;
    }
    const baseOpts = {
      attempts: 2,
      backoff: { type: 'exponential' as const, delay: 15_000 },
      removeOnComplete: 20,
      removeOnFail: 50,
    };
    try {
      const state = await prepareJobIdForEnqueue(this.queue, REINDEX_ALL_JOB_ID, {
        removeCompleted: true,
        shortenDelayMs: REINDEX_ALL_DEBOUNCE_MS,
      });
      if (state === 'reused') return true;
      const rerunState = await prepareJobIdForEnqueue(this.queue, REINDEX_ALL_RERUN_JOB_ID, {
        removeCompleted: true,
        shortenDelayMs: REINDEX_ALL_DEBOUNCE_MS,
      });
      if (rerunState === 'reused') return true;
      if (state === 'active') {
        if (rerunState === 'active') return true;
        await this.queue.add(
          'reindex-all',
          { kind: 'reindex-all' },
          { ...baseOpts, jobId: REINDEX_ALL_RERUN_JOB_ID, delay: REINDEX_ALL_DEBOUNCE_MS },
        );
        return true;
      }
      await this.queue.add(
        'reindex-all',
        { kind: 'reindex-all' },
        { ...baseOpts, jobId: REINDEX_ALL_JOB_ID, delay: REINDEX_ALL_DEBOUNCE_MS },
      );
      return true;
    } catch (err) {
      this.logger.warn({ err }, 'Не удалось поставить полную переиндексацию хранилища в очередь');
      return false;
    }
  }

  /** Ставит точечную переиндексацию списка `fileIds` в очередь BullMQ; возвращает `false` при сбое Redis. */
  async enqueueReindexFiles(fileIds: readonly string[]): Promise<boolean> {
    const unique = [...new Set(fileIds)];
    if (unique.length === 0) return true;
    if (this.connection.status && this.connection.status !== 'ready') {
      this.logger.warn(
        { count: unique.length, status: this.connection.status },
        'Пропуск точечной переиндексации файлов: Redis не готов',
      );
      return false;
    }
    try {
      await this.queue.add(
        'reindex-files',
        { kind: 'reindex-files', fileIds: unique },
        {
          attempts: 3,
          backoff: { type: 'exponential', delay: 5_000 },
          removeOnComplete: 50,
          removeOnFail: 100,
        },
      );
      return true;
    } catch (err) {
      this.logger.warn(
        { count: unique.length, err },
        'Не удалось поставить точечную переиндексацию файлов в очередь',
      );
      return false;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    this.workerConnection?.disconnect();
    await this.queue.close();
    this.connection.disconnect();
  }
}
