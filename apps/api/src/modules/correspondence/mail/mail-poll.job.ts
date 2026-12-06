import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import { isWorkersDisabled } from '../../../core/redis/bullmq-helpers.js';
import { createRedisClient } from '../../../core/redis/redis-connection.js';
import { MailInboxService } from './mail-inbox.service.js';
import { MAIL_RECEPTION_CONFIG, type MailReceptionConfig } from './mail-reception.config.js';

export const MAIL_POLL_QUEUE = 'correspondence-mail-poll';
const PREFIX = 'nodus';
/** Длительность блокировки джоба фолбэк-опроса (мс): пакетный разбор писем может идти дольше дефолтных 30 с. */
const MAIL_POLL_LOCK_DURATION_MS = 120_000;

/**
 * Фолбэк-опрос общего ящика (#56, Р4, ADR-0035): Job Scheduler BullMQ каждые
 * `MAIL_POLL_MINUTES` (10) вызывает тот же `sync('poll')` — идемпотентен
 * курсором, поэтому IDLE и опрос не конфликтуют (мьютекс в сервисе).
 * Расписание регистрируется всегда: выключенный приём циклом пропускается —
 * рубильник главный, расписание лишь тикает.
 */
@Injectable()
export class MailPollJob implements OnModuleInit, OnModuleDestroy {
  private readonly connection: Redis;
  private readonly queue: Queue<Record<string, never>>;
  private workerConnection?: Redis;
  private worker?: Worker<Record<string, never>>;

  constructor(
    private readonly inbox: MailInboxService,
    @Inject(MAIL_RECEPTION_CONFIG) private readonly config: MailReceptionConfig,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(MailPollJob.name);
    const url = process.env.REDIS_URL;
    if (!url) throw new Error('REDIS_URL не задан');
    this.connection = createRedisClient(url, 'api:bull:mail-poll', { maxRetriesPerRequest: null });
    this.queue = new Queue(MAIL_POLL_QUEUE, { connection: this.connection, prefix: PREFIX });
  }

  async onModuleInit(): Promise<void> {
    if (isWorkersDisabled()) return;
    await this.queue.upsertJobScheduler(
      'mail-poll',
      { every: this.config.pollMinutes * 60_000 },
      {
        name: 'sync',
        data: {},
        opts: { removeOnComplete: 10, removeOnFail: 50 },
      },
    );
    const url = process.env.REDIS_URL!;
    this.workerConnection = createRedisClient(
      url,
      'api:bull:mail-poll:worker',
      { maxRetriesPerRequest: null },
      { heartbeat: false },
    );
    this.worker = new Worker<Record<string, never>>(
      MAIL_POLL_QUEUE,
      async () => {
        await this.inbox.sync('poll').catch((error: unknown) => {
          // Ошибка уже учтена аккумулятором сервиса; повтор — по расписанию.
          this.logger.warn({ err: error }, 'Фолбэк-опрос не удался');
        });
      },
      {
        connection: this.workerConnection,
        prefix: PREFIX,
        concurrency: 1,
        lockDuration: MAIL_POLL_LOCK_DURATION_MS,
      },
    );
    this.worker.on('error', (error) => {
      this.logger.warn({ err: error }, 'Ошибка соединения воркера опроса почты');
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    await this.queue.close();
    this.workerConnection?.disconnect();
    this.connection.disconnect();
  }
}
