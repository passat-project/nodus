import {
  Inject,
  Injectable,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import { OCR_PROVIDER, type OcrProvider } from '../../../core/ports/ocr-provider.port.js';
import { isWorkersDisabled } from '../../../core/redis/bullmq-helpers.js';
import { createRedisClient } from '../../../core/redis/redis-connection.js';
import { FILE_OCR_CONFIG, type FileOcrConfig } from './file-ocr.config.js';
import { FILE_OCR_QUEUE, FILE_OCR_QUEUE_PREFIX, type FileOcrJobData } from './file-ocr.queue.js';
import { FileOcrService } from './file-ocr.service.js';
import { cleanupOrphanedOcrTempFiles } from './file-ocr-stream.helpers.js';

/**
 * In-process BullMQ-воркер фонового OCR (`file-ocr`, #1246, I1):
 * - `concurrency` из `OCR_CONCURRENCY` (по умолчанию 1) ограничивает пиковую
 *   нагрузку на CPU/ОЗУ контейнера `nodus_ocr`;
 * - `heartbeat: false` — безопасно для блокирующего соединения BullMQ worker;
 * - не стартует при выключенном OCR или `NODUS_WORKERS_DISABLED=1` (#1264);
 * - при исчерпании попыток фиксирует `ocrStatus = 'failed'` (без текста в логах).
 */
@Injectable()
export class FileOcrWorker implements OnModuleInit, OnModuleDestroy {
  private connection?: Redis;
  private worker?: Worker<FileOcrJobData>;

  constructor(
    @Inject(FILE_OCR_CONFIG) private readonly config: FileOcrConfig,
    private readonly service: FileOcrService,
    private readonly logger: PinoLogger,
    @Optional() @Inject(OCR_PROVIDER) private readonly ocr?: OcrProvider,
  ) {
    this.logger.setContext(FileOcrWorker.name);
  }

  onModuleInit(): void {
    // Без доступного OCR-провайдера (или в CLI-процессе) воркер не поднимаем:
    // иначе он выгребал бы и терял задачи, поставленные бэкфиллом (#1264).
    if (isWorkersDisabled() || (this.ocr && !this.ocr.isAvailable())) {
      return;
    }
    // Зачищаем осиротевшие временные файлы `nodus-api-ocr-*` после возможных OOM/SIGKILL (#1899).
    void cleanupOrphanedOcrTempFiles(0)
      .then((removed) => {
        if (removed > 0) {
          this.logger.warn({ removed }, 'Очищены осиротевшие temp-файлы потокового OCR при старте');
        }
      })
      .catch(() => undefined);
    const url = process.env.REDIS_URL;
    if (!url) throw new Error('REDIS_URL не задан');
    this.connection = createRedisClient(
      url,
      'api:bull:file-ocr:worker',
      { maxRetriesPerRequest: null },
      { heartbeat: false },
    );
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
        // Пачка из 6 сканов на CPU может выполняться > 30 с — увеличиваем lockDuration (#1264).
        lockDuration: 120_000,
      },
    );

    this.worker.on('error', (error) => {
      this.logger.warn({ err: error }, 'Ошибка соединения воркера file-ocr');
    });

    this.worker.on('failed', (job, error) => {
      const maxAttempts = job?.opts.attempts ?? 1;
      const attemptsMade = job?.attemptsMade ?? 0;
      const isUnrecoverable =
        error instanceof UnrecoverableError ||
        (error instanceof Error && error.name === 'UnrecoverableError');
      const exhausted = Boolean(job && (attemptsMade >= maxAttempts || isUnrecoverable));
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
      if (exhausted && job?.data) {
        const reason = error instanceof Error ? error.message : 'OCR job failed';
        void this.service.markFailed(job.data, reason).catch((markErr) => {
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
    this.connection?.disconnect();
  }
}
