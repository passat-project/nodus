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
    this.connection = createRedisClient(url, 'api:bull:file-ocr', {
      maxRetriesPerRequest: null,
    });
    this.queue = new Queue(FILE_OCR_QUEUE, {
      connection: this.connection,
      prefix: FILE_OCR_QUEUE_PREFIX,
    });
  }

  /** Best-effort постановка первичного анализа и маршрутизации файла. */
  async enqueueTriage(fileId: string, sourceKind: OcrSourceKind, version?: number): Promise<void> {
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

  /** Best-effort постановка пачки страниц на OCR с явным приоритетом (Fast-Track или хвост). */
  async enqueueChunk(data: Omit<FileOcrChunkJobData, 'kind'>, priority: number): Promise<void> {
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
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue.close();
    this.connection.disconnect();
  }
}
