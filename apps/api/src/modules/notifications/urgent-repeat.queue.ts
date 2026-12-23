import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';

import { createRedisClient } from '../../core/redis/redis-connection.js';
import { PinoLogger } from 'nestjs-pino';

/** Очередь повторов срочных: имя БЕЗ двоеточий (BullMQ, урок PR #157). */
export const URGENT_REPEAT_QUEUE = 'notification-repeat';
export const URGENT_QUEUE_PREFIX = 'nodus';

export function urgentRepeatSec(): number {
  return Number(process.env.NOTIFY_URGENT_REPEAT_SEC ?? 300);
}

export function urgentMaxSec(): number {
  return Number(process.env.NOTIFY_URGENT_MAX_SEC ?? 3600);
}

/**
 * Продюсер очереди повторов «срочного» (#100, ADR-0016 §5): BullMQ поверх
 * REDIS_URL, выделенное соединение (maxRetriesPerRequest=null — не делить с
 * блокирующими командами REDIS_CLIENT, паттерн ThumbnailQueue). Постановка
 * best-effort: недоступный Redis не валит доставку (повтор — усиление).
 */
/** Данные задачи повтора срочного уведомления: явный номер попытки защищает
 *  от коллизии jobId при дрейфе таймера BullMQ. */
export interface UrgentRepeatJobData {
  notificationId: string;
  attempt?: number;
}

@Injectable()
export class UrgentRepeatQueue implements OnModuleDestroy {
  private readonly connection: Redis;
  private readonly queue: Queue<UrgentRepeatJobData>;

  constructor(private readonly logger: PinoLogger) {
    this.logger.setContext(UrgentRepeatQueue.name);
    const url = process.env.REDIS_URL;
    if (!url) throw new Error('REDIS_URL не задан');
    this.connection = createRedisClient(url, 'api:bull:notification-repeat', {
      maxRetriesPerRequest: null,
    });
    this.queue = new Queue(URGENT_REPEAT_QUEUE, {
      connection: this.connection,
      prefix: URGENT_QUEUE_PREFIX,
    });
    if (typeof this.queue.on === 'function') {
      this.queue.on('error', (error) => {
        this.logger.warn({ err: error }, 'Ошибка Redis-соединения очереди повторов срочных');
      });
    }
  }

  /** jobId без двоеточий (урок #150): повторная постановка — no-op. */
  async enqueue(notificationId: string): Promise<void> {
    try {
      await this.queue.add(
        'remind',
        { notificationId, attempt: 1 },
        {
          jobId: `urgt-${notificationId}`,
          delay: urgentRepeatSec() * 1000,
          attempts: 1,
          removeOnComplete: true,
          removeOnFail: 500,
        },
      );
    } catch (error) {
      this.logger.warn(
        { notificationId, err: error },
        'Постановка повтора срочного не удалась (не критично)',
      );
    }
  }

  /** Пакетная постановка повторов срочных через `addBulk` (#1431): один раунд-трип в Redis вместо N. */
  async enqueueMany(notificationIds: readonly string[]): Promise<void> {
    if (notificationIds.length === 0) return;
    if (notificationIds.length === 1) {
      await this.enqueue(notificationIds[0]!);
      return;
    }
    const delay = urgentRepeatSec() * 1000;
    try {
      await this.queue.addBulk(
        notificationIds.map((notificationId) => ({
          name: 'remind',
          data: { notificationId, attempt: 1 },
          opts: {
            jobId: `urgt-${notificationId}`,
            delay,
            attempts: 1,
            removeOnComplete: true,
            removeOnFail: 500,
          },
        })),
      );
    } catch (error) {
      this.logger.warn(
        { count: notificationIds.length, err: error },
        'Пакетная постановка повторов срочных не удалась (не критично)',
      );
    }
  }

  /** Перепланирование следующего повтора (вызывает воркер). */
  async reenqueue(notificationId: string, nextAttempt: number): Promise<void> {
    try {
      await this.queue.add(
        'remind',
        { notificationId, attempt: nextAttempt },
        {
          jobId: `urgt-${notificationId}-${nextAttempt}`,
          delay: urgentRepeatSec() * 1000,
          attempts: 1,
          removeOnComplete: true,
          removeOnFail: 500,
        },
      );
    } catch (error) {
      this.logger.warn(
        { notificationId, err: error },
        'Перепланирование повтора срочного не удалось (не критично)',
      );
    }
  }

  /**
   * Снимает отложенные задания повторов для перечисленных уведомлений (#1786):
   * при увольнении сотрудника проактивно чистим очередь; ошибки Redis не
   * пробрасываем — страховочный guard воркера всё равно остановит повтор.
   */
  async cancelMany(notificationIds: readonly string[]): Promise<void> {
    if (notificationIds.length === 0) return;
    const maxAttempts = Math.max(1, Math.ceil(urgentMaxSec() / Math.max(1, urgentRepeatSec()))) + 1;
    try {
      await Promise.all(
        notificationIds.flatMap((notificationId) => {
          const jobIds = [`urgt-${notificationId}`];
          for (let attempt = 2; attempt <= maxAttempts; attempt += 1) {
            jobIds.push(`urgt-${notificationId}-${attempt}`);
          }
          return jobIds.map((jobId) => this.queue.remove(jobId));
        }),
      );
    } catch (error) {
      this.logger.warn(
        { count: notificationIds.length, err: error },
        'Снятие отложенных повторов срочных не удалось (не критично)',
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue.close();
    this.connection.disconnect();
  }
}
