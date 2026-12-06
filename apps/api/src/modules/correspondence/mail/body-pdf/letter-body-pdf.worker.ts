import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import { isWorkersDisabled } from '../../../../core/redis/bullmq-helpers.js';
import { createRedisClient } from '../../../../core/redis/redis-connection.js';
import {
  BODY_PDF_QUEUE,
  BODY_PDF_QUEUE_PREFIX,
  LetterBodyPdfQueue,
} from './letter-body-pdf.queue.js';
import { LetterBodyPdfService } from './letter-body-pdf.service.js';

/**
 * In-process BullMQ-воркер PDF-копий тела («Основной документ письма» #56,
 * паттерн производных #139): конвертация тяжёлая — живёт в очереди, не в
 * цикле приёма. Concurrency 1 (Chromium в Gotenberg тяжёл — общий хост).
 * Отказ — ретраи очереди; исчерпаны — флаг письма `mailBodyPdfIssue`
 * (кандидат недоступен, письмо живёт). На старте — backfill: письма с телом
 * без копии получают задачу (деплой на данные, где конвейера ещё не было).
 */
@Injectable()
export class LetterBodyPdfWorker implements OnModuleInit, OnModuleDestroy {
  private connection?: Redis;
  private worker?: Worker<{ letterId: string }>;
  /** Флаг остановки модуля: прерывает цикл фонового backfill при shutdown. */
  private closing = false;

  constructor(
    private readonly service: LetterBodyPdfService,
    private readonly queue: LetterBodyPdfQueue,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(LetterBodyPdfWorker.name);
  }

  onModuleInit(): void {
    // Без Gotenberg (или в CLI-процессе) воркер не поднимаем: иначе он впустую выедает очередь (#1264).
    if (isWorkersDisabled() || !this.service.isAvailable) return;
    this.closing = false;
    const url = process.env.REDIS_URL;
    if (!url) throw new Error('REDIS_URL не задан');
    this.connection = createRedisClient(
      url,
      'api:bull:body-pdf:worker',
      { maxRetriesPerRequest: null },
      { heartbeat: false },
    );
    this.worker = new Worker<{ letterId: string }>(
      BODY_PDF_QUEUE,
      async (job) => {
        await this.service.convert(job.data.letterId);
      },
      {
        connection: this.connection,
        concurrency: 1,
        prefix: BODY_PDF_QUEUE_PREFIX,
        // Рендер HTML→PDF в Gotenberg может длиться до 60 с — увеличиваем lockDuration,
        // чтобы BullMQ не помечал активную задачу stalled и не запускал дубль.
        lockDuration: 90_000,
      },
    );
    this.worker.on('error', (error) => {
      this.logger.warn({ err: error }, 'Ошибка соединения воркера PDF-копий тела');
    });
    this.worker.on('failed', (job, error) => {
      this.logger.warn(
        { letterId: job?.data.letterId, attempts: job?.attemptsMade, err: error },
        'PDF-копия тела не создана (ретраи очереди)',
      );
      if (job && job.attemptsMade >= (job.opts.attempts ?? 3)) {
        void this.service.markIssue(job.data.letterId, error);
      }
    });
    // Backfill запускаем асинхронно, чтобы не блокировать старт NestJS и `/health`.
    void this.backfill();
  }

  /** Стартовый прогон backlog: конвертер мог отсутствовать при приёме этих
   *  писем (или фичи ещё не было). Идемпотентность — дедуп jobId + роль. */
  private async backfill(): Promise<void> {
    try {
      const letterIds = await this.service.backlogLetterIds();
      let enqueued = 0;
      for (const letterId of letterIds) {
        if (this.closing) break;
        await this.queue.enqueue(letterId);
        enqueued += 1;
      }
      if (enqueued > 0) {
        this.logger.info({ count: enqueued }, 'Backfill PDF-копий тела');
      }
    } catch (error) {
      if (!this.closing) {
        this.logger.warn({ err: error }, 'Backfill PDF-копий тела не удался (не критично)');
      }
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.closing = true;
    await this.worker?.close();
    this.connection?.disconnect();
  }
}
