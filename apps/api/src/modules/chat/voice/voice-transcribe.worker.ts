import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import { isWorkersDisabled } from '../../../core/redis/bullmq-helpers.js';
import { createRedisClient } from '../../../core/redis/redis-connection.js';
import {
  VOICE_TRANSCRIBE_QUEUE,
  VOICE_TRANSCRIBE_QUEUE_PREFIX,
  type VoiceTranscribeJobData,
} from './voice-transcribe.queue.js';
import { VoiceTranscribeService } from './voice-transcribe.service.js';

/**
 * In-process BullMQ-воркер транскрибации голосовых (#1241, I1):
 * - `concurrency: 1` (решение владельца 04.12.2026) — сериализует запросы к 1 GPU
 *   (`GTX 1660 Ti` 6 ГБ), избегая двойного пика VRAM и OOM;
 * - `heartbeat: false` — безопасно для блокирующего соединения BullMQ worker;
 * - при исчерпании попыток переводит вложения по `fileId` в `failed` и шлёт событие.
 */
@Injectable()
export class VoiceTranscribeWorker implements OnModuleInit, OnModuleDestroy {
  private connection?: Redis;
  private worker?: Worker<VoiceTranscribeJobData>;

  constructor(
    private readonly service: VoiceTranscribeService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(VoiceTranscribeWorker.name);
  }

  onModuleInit(): void {
    if (isWorkersDisabled()) return;
    const url = process.env.REDIS_URL;
    if (!url) throw new Error('REDIS_URL не задан');
    this.connection = createRedisClient(
      url,
      'api:bull:voice-transcribe:worker',
      { maxRetriesPerRequest: null },
      { heartbeat: false },
    );
    this.worker = new Worker<VoiceTranscribeJobData>(
      VOICE_TRANSCRIBE_QUEUE,
      async (job) => {
        await this.service.processJob(job.data.attachmentId, job.data.fileId);
      },
      {
        connection: this.connection,
        concurrency: 1,
        prefix: VOICE_TRANSCRIBE_QUEUE_PREFIX,
      },
    );

    this.worker.on('failed', (job, error) => {
      const maxAttempts = job?.opts.attempts ?? 1;
      const attemptsMade = job?.attemptsMade ?? 0;
      const exhausted = Boolean(job && attemptsMade >= maxAttempts);
      this.logger.warn(
        {
          attachmentId: job?.data.attachmentId,
          fileId: job?.data.fileId,
          attemptsMade,
          maxAttempts,
          exhausted,
          err: error,
        },
        exhausted
          ? 'Транскрибация голосового не удалась после всех попыток — статус failed'
          : 'Попытка транскрибации голосового не удалась — будет повтор',
      );
      if (exhausted && job?.data.fileId) {
        void this.service.markFailedByFileId(job.data.fileId).catch((markErr) => {
          this.logger.warn(
            { fileId: job.data.fileId, err: markErr },
            'Не удалось перевести голосовое в статус failed после исчерпания попыток',
          );
        });
      }
    });
    this.worker.on('error', (error) => {
      this.logger.warn({ err: error }, 'Ошибка воркера транскрибации голосовых');
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    this.connection?.disconnect();
  }
}
