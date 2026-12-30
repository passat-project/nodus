import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import { prepareJobIdForEnqueue } from '../../../core/redis/bullmq-helpers.js';
import { createRedisClient } from '../../../core/redis/redis-connection.js';
import {
  FILE_OCR_CONFIG,
  priorityForSource,
  type FileOcrConfig,
  type OcrSourceKind,
} from './file-ocr.config.js';

/** Имя очереди BullMQ (без двоеточий — gotcha #150/#157). */
export const FILE_OCR_QUEUE = 'file-ocr';
export const FILE_OCR_QUEUE_PREFIX = 'nodus';

/** Задача первичного triage файла (нативный текст + дедупликация + постановка пачек OCR). */
export interface FileOcrTriageJobData {
  kind: 'triage';
  fileId: string;
  version?: number;
  sourceKind: OcrSourceKind;
}

/** Задача распознавания конкретной пачки страниц PDF или растрового изображения. */
export interface FileOcrChunkJobData {
  kind: 'chunk';
  fileId: string;
  version: number;
  fileKind: 'pdf' | 'image';
  pages: number[];
  sourceKind: OcrSourceKind;
  contentSha256: string;
}

export type FileOcrJobData = FileOcrTriageJobData | FileOcrChunkJobData;

/**
 * Продюсер очереди BullMQ `file-ocr` (#1246):
 * использует нативные приоритеты BullMQ (меньшее число = выше приоритет),
 * чтобы вложения писем и Fast-Track шапки (стр. 1–2) мгновенно обгоняли
 * хвосты многостраничных сканов и обычные документы.
 */
@Injectable()
export class FileOcrQueue implements OnModuleDestroy {
  private readonly connection: Redis;
  private readonly queue: Queue<FileOcrJobData>;

  constructor(
    @Inject(FILE_OCR_CONFIG) private readonly config: FileOcrConfig,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(FileOcrQueue.name);
    const url = process.env.REDIS_URL;
    if (!url) throw new Error('REDIS_URL не задан');
    // Продюсер fail-fast: сбой Redis не должен подвешивать EventDispatcher или triage-воркер (#1709).
    this.connection = createRedisClient(url, 'api:bull:file-ocr', {
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    });
    this.queue = new Queue(FILE_OCR_QUEUE, {
      connection: this.connection,
      prefix: FILE_OCR_QUEUE_PREFIX,
    });
    if (typeof this.queue.on === 'function') {
      this.queue.on('error', (err) => {
        this.logger.warn({ err }, 'Ошибка Redis-соединения очереди OCR');
      });
    }
  }

  /** Возвращает число ожидающих/отложенных/активных задач в `file-ocr` или `null` при сбое/неготовности Redis (fail-closed, #1899). */
  async getPendingCount(): Promise<number | null> {
    if (this.connection.status && this.connection.status !== 'ready') return null;
    if (typeof this.queue.getJobCounts !== 'function') return null;
    try {
      const counts = await this.queue.getJobCounts('wait', 'prioritized', 'active', 'delayed');
      return (
        (counts.wait ?? 0) +
        (counts.prioritized ?? 0) +
        (counts.active ?? 0) +
        (counts.delayed ?? 0)
      );
    } catch {
      return null;
    }
  }

  /**
   * Возвращает число задач с указанными приоритетами (плюс `wait` и `active`) через штатный
   * `Queue.getCountsPerPriority` или `null` при неготовности/ошибке Redis (fail-closed, #1941).
   * Позволяет авто-добору пропускать приоритетные документы (`letter`, `kb`, `task`, `project`)
   * поверх длинного хвоста картинок чатов (`priority: 20`).
   */
  async getPendingCountForPriorities(priorities: readonly number[]): Promise<number | null> {
    if (this.connection.status && this.connection.status !== 'ready') return null;
    if (typeof this.queue.getCountsPerPriority !== 'function') return null;
    // Приоритет 0 в BullMQ (`getCountsPerPriority-2.lua`) возвращает `LLEN wait`, который уже
    // суммируется через `baseCounts.wait`, поэтому в `getCountsPerPriority` передаём строго `p > 0` (#1941).
    const unique = [...new Set(priorities.filter((p) => Number.isInteger(p) && p > 0))];
    if (unique.length === 0) return 0;
    try {
      const [perPriority, baseCounts] = await Promise.all([
        this.queue.getCountsPerPriority(unique),
        typeof this.queue.getJobCounts === 'function'
          ? this.queue.getJobCounts('wait', 'active')
          : Promise.resolve({ wait: 0, active: 0 }),
      ]);
      let total = (baseCounts.wait ?? 0) + (baseCounts.active ?? 0);
      for (const prio of unique) {
        total += perPriority[String(prio)] ?? 0;
      }
      return total;
    } catch {
      return null;
    }
  }

  /** Best-effort постановка первичного анализа и маршрутизации файла. */
  async enqueueTriage(fileId: string, sourceKind: OcrSourceKind, version?: number): Promise<void> {
    if (this.connection.status && this.connection.status !== 'ready') {
      this.logger.warn(
        { fileId, sourceKind, version, status: this.connection.status },
        'Пропуск triage-задачи OCR: Redis не готов',
      );
      return;
    }
    const jobId =
      version !== undefined ? `ocr-triage-${fileId}-v${version}` : `ocr-triage-${fileId}`;
    const priority = priorityForSource(this.config, sourceKind);
    try {
      const action = await prepareJobIdForEnqueue(this.queue, jobId, {
        removeCompleted: true,
        priority,
      });
      if (action !== 'ready') return;
      await this.queue.add(
        'triage',
        { kind: 'triage', fileId, ...(version !== undefined ? { version } : {}), sourceKind },
        {
          jobId,
          priority,
          attempts: 3,
          backoff: { type: 'exponential', delay: 5_000 },
          removeOnComplete: true,
          removeOnFail: 200,
        },
      );
    } catch (error) {
      this.logger.warn(
        { fileId, sourceKind, version, err: error },
        'Постановка triage-задачи OCR в очередь не удалась',
      );
    }
  }

  /** Постановка пачки страниц на OCR с явным приоритетом (Fast-Track или хвост).
   *  При `throwOnError: true` пробрасывает ошибку Redis, чтобы BullMQ повторил triage (#1709). */
  async enqueueChunk(
    data: Omit<FileOcrChunkJobData, 'kind'>,
    priority: number,
    opts?: { throwOnError?: boolean },
  ): Promise<void> {
    if (this.connection.status && this.connection.status !== 'ready') {
      const err = new Error(`Redis не готов для постановки OCR-чанка (${this.connection.status})`);
      this.logger.warn(
        { fileId: data.fileId, version: data.version, pages: data.pages, err },
        'Пропуск пачки страниц OCR: Redis не готов',
      );
      if (opts?.throwOnError) throw err;
      return;
    }
    const first = data.pages[0] ?? 1;
    const last = data.pages[data.pages.length - 1] ?? first;
    const jobId = `ocr-chunk-${data.fileId}-v${data.version}-p${first}-${last}`;
    try {
      const action = await prepareJobIdForEnqueue(this.queue, jobId, {
        removeCompleted: true,
        priority,
      });
      if (action !== 'ready') return;
      await this.queue.add(
        'chunk',
        { kind: 'chunk', ...data },
        {
          jobId,
          priority,
          attempts: 3,
          backoff: { type: 'exponential', delay: 10_000 },
          removeOnComplete: true,
          removeOnFail: 200,
        },
      );
    } catch (error) {
      this.logger.warn(
        { fileId: data.fileId, version: data.version, pages: data.pages, err: error },
        'Постановка пачки страниц OCR в очередь не удалась',
      );
      if (opts?.throwOnError) throw error;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue.close();
    this.connection.disconnect();
  }
}
