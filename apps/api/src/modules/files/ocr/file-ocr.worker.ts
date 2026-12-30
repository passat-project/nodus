import {
  Inject,
  Injectable,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { DelayedError, UnrecoverableError, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import { OCR_PROVIDER, type OcrProvider } from '../../../core/ports/ocr-provider.port.js';
import { isWorkersDisabled } from '../../../core/redis/bullmq-helpers.js';
import { createRedisClient } from '../../../core/redis/redis-connection.js';
import {
  computeOcrUnavailableDelayMs,
  extractErrorCode,
  isOcrTransientUnavailableError,
  MAX_OCR_UNAVAILABLE_DEFERRALS,
} from './file-ocr-circuit.helper.js';
import { FILE_OCR_CONFIG, type FileOcrConfig } from './file-ocr.config.js';
import { FILE_OCR_QUEUE, FILE_OCR_QUEUE_PREFIX, type FileOcrJobData } from './file-ocr.queue.js';
import { FileOcrService } from './file-ocr.service.js';
import { cleanupOrphanedOcrTempFiles } from './file-ocr-stream.helpers.js';

/**
 * In-process BullMQ-воркер фонового OCR (`file-ocr`, #1246, #1941, I1):
 * - `concurrency` из `OCR_CONCURRENCY` (по умолчанию 1) ограничивает пиковую
 *   нагрузку на CPU/ОЗУ контейнера `nodus_ocr`;
 * - `heartbeat: false` — безопасно для блокирующего соединения BullMQ worker;
 * - не стартует при выключенном OCR или `NODUS_WORKERS_DISABLED=1` (#1264);
 * - при временной недоступности `nodus_ocr` (`ECONNREFUSED`/`503`) ставит локальную
 *   паузу воркера (`5 → 30 с`) и переносит задачу в `delayed` через `DelayedError`,
 *   не сжигая `attemptsMade` и предотвращая шторм ошибок в Redis/логах (#1941);
 * - при исчерпании попыток фиксирует `ocrStatus = 'failed'` (без текста в логах).
 */
@Injectable()
export class FileOcrWorker implements OnModuleInit, OnModuleDestroy {
  private connection?: Redis;
  private worker?: Worker<FileOcrJobData>;
  private consecutiveUnavailable = 0;
  private resumeTimer?: ReturnType<typeof setTimeout>;
  private destroying = false;

  constructor(
    @Inject(FILE_OCR_CONFIG) private readonly config: FileOcrConfig,
    private readonly service: FileOcrService,
    private readonly logger: PinoLogger,
    @Optional() @Inject(OCR_PROVIDER) private readonly ocr?: OcrProvider,
  ) {
    this.logger.setContext(FileOcrWorker.name);
  }

  async onModuleInit(): Promise<void> {
    // Без доступного OCR-провайдера (или в CLI-процессе) воркер не поднимаем:
    // иначе он выгребал бы и терял задачи, поставленные бэкфиллом (#1264).
    if (isWorkersDisabled() || (this.ocr && !this.ocr.isAvailable())) {
      return;
    }
    // Зачищаем осиротевшие временные файлы `nodus-api-ocr-*` СТРОГО ДО старта воркера (без гонки с первой задачей, #1899).
    const removed = await cleanupOrphanedOcrTempFiles(0).catch(() => 0);
    if (removed > 0) {
      this.logger.warn({ removed }, 'Очищены осиротевшие temp-файлы потокового OCR при старте');
    }
    const url = process.env.REDIS_URL;
    if (!url) throw new Error('REDIS_URL не задан');
    this.connection = createRedisClient(
      url,
      'api:bull:file-ocr:worker',
      { maxRetriesPerRequest: null },
      { heartbeat: false },
    );
    this.destroying = false;
    this.worker = new Worker<FileOcrJobData>(
      FILE_OCR_QUEUE,
      async (job, token) => this.handleJob(job, token),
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

  /** Обрабатывает задачу OCR с защитой от шторма `ECONNREFUSED`/`503` во время рестарта `nodus_ocr` (#1941). */
  private async handleJob(job: Job<FileOcrJobData>, token?: string): Promise<void> {
    try {
      if (job.data.kind === 'triage') {
        await this.service.processTriage(job.data);
      } else {
        await this.service.processChunk(job.data);
      }
      this.consecutiveUnavailable = 0;
    } catch (error) {
      if (!isOcrTransientUnavailableError(error)) {
        throw error;
      }
      this.consecutiveUnavailable += 1;
      const delayMs = computeOcrUnavailableDelayMs(this.consecutiveUnavailable);
      this.pauseForCooldown(delayMs);

      const attemptsStarted = job.attemptsStarted ?? 0;
      const causeCode = extractErrorCode(error) ?? 'HTTP_503';
      if (
        attemptsStarted < MAX_OCR_UNAVAILABLE_DEFERRALS &&
        typeof job.moveToDelayed === 'function'
      ) {
        try {
          await job.moveToDelayed(Date.now() + delayMs, token);
          this.logger.warn(
            {
              jobKind: job.data.kind,
              fileId: job.data.fileId,
              delayMs,
              consecutiveUnavailable: this.consecutiveUnavailable,
              attemptsStarted,
              causeCode,
            },
            'Сервис OCR временно недоступен — задача отложена без расхода попыток',
          );
          throw new DelayedError();
        } catch (delayErr) {
          if (delayErr instanceof DelayedError) throw delayErr;
          // Если lock задачи уже потерян или Redis недоступен — откатываемся к штатному ретраю BullMQ.
        }
      }
      throw error;
    }
  }

  /** Ставит локальный воркер на короткую паузу (без глобальной паузы Redis-очереди) до восстановления `nodus_ocr` (#1941). */
  private pauseForCooldown(delayMs: number): void {
    if (this.destroying || !this.worker || this.resumeTimer) return;
    if (typeof this.worker.pause === 'function') {
      void Promise.resolve(this.worker.pause(true)).catch(() => undefined);
    }
    this.resumeTimer = setTimeout(() => {
      this.resumeTimer = undefined;
      if (!this.destroying && typeof this.worker?.resume === 'function') {
        void Promise.resolve(this.worker.resume()).catch(() => undefined);
      }
    }, delayMs);
    this.resumeTimer.unref?.();
  }

  async onModuleDestroy(): Promise<void> {
    this.destroying = true;
    if (this.resumeTimer) {
      clearTimeout(this.resumeTimer);
      this.resumeTimer = undefined;
    }
    await this.worker?.close();
    this.connection?.disconnect();
  }
}
