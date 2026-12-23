import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import { isWorkersDisabled } from '../../../core/redis/bullmq-helpers.js';
import { createRedisClient, duplicateRedisClient } from '../../../core/redis/redis-connection.js';
import { companyDate, companyTimeZone } from '../../../core/time/company-time.js';
import { AbsenceRemindersService } from './absence-reminders.service.js';

/** Имя BullMQ-очереди утренних напоминаний отсутствий (без двоеточий). */
export const ABSENCE_REMINDERS_QUEUE = 'absence-reminders';
/** Префикс BullMQ-ключей в Redis. */
export const ABSENCE_REMINDERS_PREFIX = 'nodus';

/**
 * Планировщик и воркер утренних напоминаний о плановых отсутствиях (#1485):
 * регистрирует ежедневный Job Scheduler в 08:30 по часовому поясу компании
 * и одноразовый тик через 30 с после старта API, обрабатывает задачи с `concurrency: 1`.
 */
@Injectable()
export class AbsenceRemindersJob implements OnModuleInit, OnModuleDestroy {
  private connection?: Redis;
  private queue?: Queue<Record<string, never>>;
  private workerConnection?: Redis;
  private worker?: Worker<Record<string, never>>;

  constructor(
    private readonly service: AbsenceRemindersService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(AbsenceRemindersJob.name);
  }

  /** Инициализирует очередь, ежедневное расписание, startup-тик и воркер BullMQ. */
  async onModuleInit(): Promise<void> {
    if (isWorkersDisabled()) return;
    const url = process.env.REDIS_URL;
    if (!url) return;

    this.connection = createRedisClient(url, 'absence-reminders-queue', {
      maxRetriesPerRequest: null,
    });
    this.queue = new Queue<Record<string, never>>(ABSENCE_REMINDERS_QUEUE, {
      connection: this.connection,
      prefix: ABSENCE_REMINDERS_PREFIX,
    });
    this.queue.on('error', (error) => {
      this.logger.warn({ err: error }, 'Ошибка очереди напоминаний отсутствий');
    });

    try {
      await this.queue.upsertJobScheduler(
        'absence-reminders-daily',
        { pattern: '30 8 * * *', tz: companyTimeZone() },
        {
          name: 'sweep',
          data: {},
          opts: {
            attempts: 3,
            backoff: { type: 'exponential', delay: 5_000 },
            removeOnComplete: 20,
            removeOnFail: 50,
          },
        },
      );
      await this.queue.add(
        'sweep-startup',
        {},
        {
          jobId: `absence-reminders-startup-${companyDate(new Date())}`,
          delay: 30_000,
          attempts: 3,
          backoff: { type: 'exponential', delay: 5_000 },
          removeOnComplete: true,
          removeOnFail: true,
        },
      );
    } catch (error) {
      this.logger.warn(
        { err: error },
        'Не удалось зарегистрировать расписание утренних напоминаний отсутствий',
      );
    }

    this.workerConnection = duplicateRedisClient(this.connection, 'absence-reminders-worker');
    this.worker = new Worker<Record<string, never>>(
      ABSENCE_REMINDERS_QUEUE,
      async () => {
        await this.service.sweepOnce();
      },
      {
        connection: this.workerConnection,
        prefix: ABSENCE_REMINDERS_PREFIX,
        concurrency: 1,
      },
    );

    this.worker.on('failed', (job, error) => {
      this.logger.warn(
        { jobId: job?.id, err: error },
        'Ошибка обработки утреннего напоминания об отсутствии',
      );
    });
    this.worker.on('error', (error) => {
      this.logger.warn({ err: error }, 'Ошибка воркера напоминаний отсутствий');
    });
  }

  /** Корректно останавливает воркер, очередь и закрывает Redis-соединения. */
  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    this.workerConnection?.disconnect();
    await this.queue?.close();
    this.connection?.disconnect();
  }
}
