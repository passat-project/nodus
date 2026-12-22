import {
  Inject,
  Injectable,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import { ORPHAN_MEDIA_GRACE_MS } from '../../core/dashboard/dashboard-media.helper.js';
import { FILE_STORAGE, type FileStorage } from '../../core/ports/file-storage.port.js';
import { isWorkersDisabled } from '../../core/redis/bullmq-helpers.js';
import { createRedisClient } from '../../core/redis/redis-connection.js';
import { HomeMediaMaintenanceRepository } from './home-media-maintenance.repository.js';

/** Имя очереди уборки сирот медиа дашбордов (без двоеточий — требование BullMQ). */
export const DASHBOARD_MEDIA_SWEEP_QUEUE = 'dashboard-media-orphan-sweep';
export const DASHBOARD_MEDIA_SWEEP_PREFIX = 'nodus';

/** Периодичность фоновой проверки сирот `report_files` (30 минут). */
const SWEEP_INTERVAL_MS = 30 * 60_000;

/**
 * Фоновый BullMQ sweeper сирот `report_files`: периодически удаляет записи
 * загруженных, но не сохранённых в документ изображений старше `ORPHAN_MEDIA_GRACE_MS`,
 * и best-effort освобождает неиспользуемые файлы в `FILE_STORAGE`.
 */
@Injectable()
export class HomeMediaOrphanSweeperJob implements OnModuleInit, OnModuleDestroy {
  private queueConnection: Redis | null = null;
  private workerConnection: Redis | null = null;
  private queue?: Queue<Record<string, never>>;
  private worker?: Worker<Record<string, never>>;

  constructor(
    private readonly maintenance: HomeMediaMaintenanceRepository,
    private readonly logger: PinoLogger,
    @Optional() @Inject(FILE_STORAGE) private readonly storage?: FileStorage,
  ) {
    this.logger.setContext(HomeMediaOrphanSweeperJob.name);
  }

  async onModuleInit(): Promise<void> {
    if (isWorkersDisabled()) return;
    const url = process.env.REDIS_URL;
    if (!url) return;
    this.queueConnection = createRedisClient(url, 'api:bull:dashboard-media-sweep', {
      maxRetriesPerRequest: null,
    });
    this.queue = new Queue(DASHBOARD_MEDIA_SWEEP_QUEUE, {
      connection: this.queueConnection,
      prefix: DASHBOARD_MEDIA_SWEEP_PREFIX,
    });
    if (typeof this.queue.on === 'function') {
      this.queue.on('error', (error) => {
        this.logger.warn({ err: error }, 'Ошибка Redis-соединения очереди уборки медиа дашбордов');
      });
    }
    await this.queue.upsertJobScheduler(
      'dashboard-media-orphan-sweep',
      { every: SWEEP_INTERVAL_MS },
      {
        name: 'sweep',
        data: {},
        opts: { removeOnComplete: 10, removeOnFail: 50 },
      },
    );
    this.workerConnection = createRedisClient(
      url,
      'api:bull:dashboard-media-sweep:worker',
      { maxRetriesPerRequest: null },
      { heartbeat: false },
    );
    this.worker = new Worker<Record<string, never>>(
      DASHBOARD_MEDIA_SWEEP_QUEUE,
      async () => {
        await this.runOnce();
      },
      {
        connection: this.workerConnection,
        prefix: DASHBOARD_MEDIA_SWEEP_PREFIX,
        concurrency: 1,
      },
    );
    this.worker.on('failed', (_job, error) => {
      this.logger.warn({ err: error }, 'Уборка сирот медиа дашбордов не удалась');
    });
    this.worker.on('error', (error) => {
      this.logger.warn({ err: error }, 'Ошибка воркера уборки медиа дашбордов');
    });
  }

  /** Один проход очистки сирот `report_files` (публичный для тестов). */
  async runOnce(graceWindowMs: number = ORPHAN_MEDIA_GRACE_MS): Promise<string[]> {
    const removedFileIds = await this.maintenance.sweepOrphans(graceWindowMs);
    if (removedFileIds.length > 0 && this.storage) {
      // Удаляем из хранилища батчами по 100 файлов, не перегружая единичный вызов S3/SILO.
      const REMOVE_CHUNK = 100;
      for (let i = 0; i < removedFileIds.length; i += REMOVE_CHUNK) {
        const chunk = removedFileIds.slice(i, i + REMOVE_CHUNK);
        await this.storage.remove(chunk).catch((error: unknown) => {
          this.logger.warn(
            { count: chunk.length, err: error },
            'Не удалось удалить освободившиеся медиа-файлы дашбордов из хранилища',
          );
        });
      }
    }
    return removedFileIds;
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    this.workerConnection?.disconnect();
    await this.queue?.close();
    this.queueConnection?.disconnect();
  }
}
