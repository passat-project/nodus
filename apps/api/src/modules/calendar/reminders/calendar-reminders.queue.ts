import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import { isWorkersDisabled } from '../../../core/redis/bullmq-helpers.js';
import { createRedisClient } from '../../../core/redis/redis-connection.js';

/** Имя очереди напоминаний календаря (без двоеточий — урок #150). */
export const CALENDAR_REMINDERS_QUEUE = 'calendar-reminders';
/** Префикс BullMQ-ключей в Redis. */
export const CALENDAR_REMINDERS_PREFIX = 'nodus';

/** Полезная нагрузка джоба планировщика напоминаний. */
export interface CalendarRemindersJobData {
  kind: 'sweep' | 'horizon';
}

/**
 * Планировщик очереди напоминаний календаря (#471 Р6):
 * регистрирует минутный `sweep` и ежедневный `horizon` (03:00 `Europe/Minsk`) через `upsertJobScheduler`,
 * а также одноразовый прогрев горизонта через 30 с после старта. При `NODUS_WORKERS_DISABLED=1`
 * или пустом `REDIS_URL` не создаёт соединений (совместимо с CLI/интеграционными тестами).
 */
@Injectable()
export class CalendarRemindersQueue implements OnModuleInit, OnModuleDestroy {
  private connection?: Redis;
  private queue?: Queue<CalendarRemindersJobData>;

  constructor(private readonly logger: PinoLogger) {
    this.logger.setContext(CalendarRemindersQueue.name);
  }

  async onModuleInit(): Promise<void> {
    if (isWorkersDisabled()) return;
    const url = process.env.REDIS_URL;
    if (!url) return;
    this.connection = createRedisClient(url, 'api:bull:calendar-reminders', {
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
    });
    this.queue = new Queue<CalendarRemindersJobData>(CALENDAR_REMINDERS_QUEUE, {
      connection: this.connection,
      prefix: CALENDAR_REMINDERS_PREFIX,
    });
    try {
      await this.queue.upsertJobScheduler(
        'calendar-reminders-sweep',
        { every: 60_000 },
        {
          name: 'sweep',
          data: { kind: 'sweep' },
          opts: { removeOnComplete: 50, removeOnFail: 100 },
        },
      );
      await this.queue.upsertJobScheduler(
        'calendar-reminders-horizon',
        { pattern: '0 3 * * *', tz: 'Europe/Minsk' },
        {
          name: 'horizon',
          data: { kind: 'horizon' },
          opts: {
            attempts: 3,
            backoff: { type: 'exponential', delay: 5_000 },
            removeOnComplete: 20,
            removeOnFail: 50,
          },
        },
      );
      await this.queue.add(
        'horizon-startup',
        { kind: 'horizon' },
        {
          jobId: 'calendar-reminders-horizon-startup',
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
        'Не удалось зарегистрировать расписание напоминаний календаря',
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue?.close();
    this.connection?.disconnect();
  }
}
