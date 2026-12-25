import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import { isWorkersDisabled } from '../../../core/redis/bullmq-helpers.js';
import { createRedisClient } from '../../../core/redis/redis-connection.js';
import {
  CALENDAR_REMINDERS_PREFIX,
  CALENDAR_REMINDERS_QUEUE,
  type CalendarRemindersJobData,
} from './calendar-reminders.queue.js';
import { CalendarRemindersService } from './calendar-reminders.service.js';

/**
 * Фоновый BullMQ-воркер напоминаний календаря (#471 Р6):
 * выполняет `sweepOnce()` и `extendHorizon()` с `concurrency: 1`.
 * При `NODUS_WORKERS_DISABLED=1` или пустом `REDIS_URL` не запускается.
 */
@Injectable()
export class CalendarRemindersWorker implements OnModuleInit, OnModuleDestroy {
  private connection?: Redis;
  private worker?: Worker<CalendarRemindersJobData>;

  constructor(
    private readonly reminders: CalendarRemindersService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(CalendarRemindersWorker.name);
  }

  onModuleInit(): void {
    if (isWorkersDisabled()) return;
    const url = process.env.REDIS_URL;
    if (!url) return;
    this.connection = createRedisClient(
      url,
      'api:bull:calendar-reminders:worker',
      { maxRetriesPerRequest: null },
      { heartbeat: false },
    );
    this.worker = new Worker<CalendarRemindersJobData>(
      CALENDAR_REMINDERS_QUEUE,
      async (job) => {
        if (job.data.kind === 'horizon') {
          await this.reminders.extendHorizon();
          return;
        }
        await this.reminders.sweepOnce();
      },
      {
        connection: this.connection,
        prefix: CALENDAR_REMINDERS_PREFIX,
        concurrency: 1,
        lockDuration: 120_000,
        stalledInterval: 30_000,
      },
    );
    this.worker.on('failed', (job, error) => {
      this.logger.warn(
        { jobId: job?.id, kind: job?.data?.kind, err: error },
        'Ошибка обработки напоминаний календаря',
      );
    });
    this.worker.on('stalled', (jobId) => {
      this.logger.warn({ jobId }, 'Задача напоминаний календаря зависла (stalled)');
    });
    this.worker.on('error', (error) => {
      this.logger.warn({ err: error }, 'Ошибка воркера напоминаний календаря');
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    this.connection?.disconnect();
  }
}
