import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import { createRedisClient } from '../../../core/redis/redis-connection.js';

/** Имя очереди BullMQ (без двоеточий — gotcha #150/#157). */
export const VOICE_TRANSCRIBE_QUEUE = 'voice-transcribe';
export const VOICE_TRANSCRIBE_QUEUE_PREFIX = 'nodus';

/** Полезная нагрузка задачи транскрибации голосового сообщения. */
export interface VoiceTranscribeJobData {
  attachmentId: string;
  fileId: string;
}

/**
 * Продюсер очереди BullMQ `voice-transcribe` (#1241):
 * снимает тяжёлый GPU/HTTP-вызов транскрибации с HTTP-потока отправки сообщений.
 * `jobId = vtr-<fileId>` (без двоеточий) дедуплицирует повторные постановки
 * одного и того же файла (в т.ч. при пересылке). `removeOnComplete: true`
 * позволяет перезапустить расшифровку без блокировки по старому `jobId`.
 */
@Injectable()
export class VoiceTranscribeQueue implements OnModuleDestroy {
  private readonly connection: Redis;
  private readonly queue: Queue<VoiceTranscribeJobData>;

  constructor(private readonly logger: PinoLogger) {
    this.logger.setContext(VoiceTranscribeQueue.name);
    const url = process.env.REDIS_URL;
    if (!url) throw new Error('REDIS_URL не задан');
    this.connection = createRedisClient(url, 'api:bull:voice-transcribe', {
      maxRetriesPerRequest: null,
    });
    this.queue = new Queue(VOICE_TRANSCRIBE_QUEUE, {
      connection: this.connection,
      prefix: VOICE_TRANSCRIBE_QUEUE_PREFIX,
    });
  }

  /** Best-effort постановка первичной транскрибации по `fileId`. */
  async enqueue(attachmentId: string, fileId: string): Promise<void> {
    const jobId = `vtr-${fileId}`;
    try {
      await this.queue.add(
        'transcribe',
        { attachmentId, fileId },
        {
          jobId,
          attempts: 3,
          backoff: { type: 'exponential', delay: 5_000 },
          removeOnComplete: true,
          removeOnFail: 200,
        },
      );
    } catch (error) {
      this.logger.warn(
        { attachmentId, fileId, err: error },
        'Постановка транскрибации голосового в очередь не удалась',
      );
    }
  }

  /**
   * Повторная постановка после `failed`: если в Redis остался старый упавший job
   * с тем же `jobId`, сначала удаляем его, чтобы BullMQ принял новую попытку.
   */
  async enqueueRetry(attachmentId: string, fileId: string): Promise<void> {
    const jobId = `vtr-${fileId}`;
    try {
      const existing = await this.queue.getJob(jobId);
      if (existing && (await existing.isFailed())) {
        await existing.remove();
      }
    } catch (error) {
      this.logger.warn(
        { attachmentId, fileId, err: error },
        'Не удалось очистить старую упавшую задачу транскрибации перед повтором',
      );
    }
    await this.enqueue(attachmentId, fileId);
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue.close();
    this.connection.disconnect();
  }
}
