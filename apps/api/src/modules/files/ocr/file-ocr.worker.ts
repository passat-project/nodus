import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import { createRedisClient } from '../../../core/redis/redis-connection.js';
import { FILE_OCR_CONFIG, type FileOcrConfig } from './file-ocr.config.js';
import { FILE_OCR_QUEUE, FILE_OCR_QUEUE_PREFIX, type FileOcrJobData } from './file-ocr.queue.js';
import { FileOcrService } from './file-ocr.service.js';

/**
 * In-process BullMQ-воркер фонового OCR (`file-ocr`, #1246, I1):
 * - `concurrency` из `OCR_CONCURRENCY` (по умолчанию 1) ограничивает пиковую
 *   нагрузку на CPU/ОЗУ контейнера `nodus_ocr`;
 * - `heartbeat: false` — безопасно для блокирующего соединения BullMQ worker;
 * - при исчерпании попыток фиксирует `ocrStatus = 'failed'` (без текста в логах).
 */
@Injectable()
export class FileOcrWorker implements OnModuleInit, OnModuleDestroy {
  private readonly connection: Redis;
  private worker?: Worker<FileOcrJobData>;

  constructor(
    @Inject(FILE_OCR_CONFIG) private readonly config: FileOcrConfig,
    private readonly service: FileOcrService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(FileOcrWorker.name);
    const url = process.env.REDIS_URL;
    if (!url) throw new Error('REDIS_URL не задан');
    this.connection = createRedisClient(
      url,
      'api:bull:file-ocr:worker',
      { maxRetriesPerRequest: null },
      { heartbeat: false },
    );
  }

  onModuleInit(): void {
    this.worker = new Worker<FileOcrJobData>(
      FILE_OCR_QUEUE,
      async (job) => {
        if (job.data.kind === 'triage') {
          await this.service.processTriage(job.data);
        } else {
          await this.service.processChunk(job.data);
        }
      },
      {
        connection: this.connection,
        concurrency: this.config.concurrency,
        prefix: FILE_OCR_QUEUE_PREFIX,
      },
    );

    this.worker.on('failed', (job, error) => {
      const maxAttempts = job?.opts.attempts ?? 1;
      const attemptsMade = job?.attemptsMade ?? 0;
      const exhausted = Boolean(job && attemptsMade >= maxAttempts);
      this.logger.warn(
        {
          jobKind: job?.data.kind,
          fileId: job?.data.fileId,
          attemptsMade,
          maxAttempts,
          exhausted,
          err: error,
        },
        exhausted
          ? 'Задача OCR завершилась ошибкой после всех попыток'
          : 'Попытка OCR не удалась — будет повтор',
      );
      if (exhausted && job?.data.fileId) {
        const reason = error instanceof Error ? error.message : 'OCR job failed';
        void this.service.markFailed(job.data.fileId, reason).catch((markErr) => {
          this.logger.warn(
            { fileId: job.data.fileId, err: markErr },
            'Не удалось зафиксировать статус failed для OCR',
          );
        });
      }
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    this.connection.disconnect();
  }
}
