import { Inject, Injectable, Optional, type OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import { createRedisClient } from '../../core/redis/redis-connection.js';
import { REDIS_CLIENT } from '../../core/redis/redis.module.js';
import { readWebPushRuntimeConfig } from './web-push.service.js';

/** Очередь фоновой доставки Web Push: имя БЕЗ двоеточий (BullMQ, урок PR #157). */
export const WEB_PUSH_QUEUE = 'notification-web-push';
export const WEB_PUSH_QUEUE_PREFIX = 'nodus';

/** Базовая отсрочка чатового Web Push (перекрывает dwell + RTT + outbox, #1624). */
export const WEB_PUSH_BASE_DELAY_MS = 3_000;
/** Пауза Web Push при активном ПК (`nodus:presence:online:<userId>`, ориентир Telegram `notifyCloudDelay`, #1624). */
export const WEB_PUSH_ONLINE_DELAY_MS = 30_000;
/** Жёсткий таймаут чтения Redis-presence, чтобы сбой Redis не тормозил `EventDispatcher` (#1624). */
export const WEB_PUSH_PRESENCE_TIMEOUT_MS = 150;
/** Префикс ключа эфемерного присутствия ПК (зеркалится `apps/gateway`, #1624). */
export const PRESENCE_ONLINE_KEY_PREFIX = 'nodus:presence:online:';

export interface WebPushJobData {
  notificationId: string;
  attempt: number;
}

/** Элемент постановки Web Push в очередь с метаданными для расчёта `delay` (#1624). */
export interface WebPushEnqueueItem {
  notificationId: string;
  userId?: string;
  priority?: string;
  /** `true` для чатовых уведомлений (`conversationId != null`), иначе `false`. */
  isChat?: boolean;
}

/**
 * Вычисляет отсрочку (`delay`, мс) Web Push по приоритету, типу источника и
 * активности ПК (#1624):
 * 1. `urgent` (в т.ч. повторы) → `3 с` при активном ПК / `0 с` в фоне;
 * 2. Не-`urgent` при активном ПК → `30 с` (и чат, и задачи/письма/проекты);
 * 3. Не-`urgent` в фоне (`offline`/`away`) → `3 с` для чатов / `0 с` для не-чатовых.
 */
export function computeWebPushDelayMs(item: WebPushEnqueueItem, isOnline: boolean): number {
  if (item.priority === 'urgent') {
    return isOnline ? WEB_PUSH_BASE_DELAY_MS : 0;
  }
  if (isOnline) {
    return WEB_PUSH_ONLINE_DELAY_MS;
  }
  return item.isChat === true ? WEB_PUSH_BASE_DELAY_MS : 0;
}

function normalizeItem(input: string | WebPushEnqueueItem): WebPushEnqueueItem {
  return typeof input === 'string' ? { notificationId: input } : input;
}

/**
 * Продюсер фоновой очереди Web Push (#1283, #1624, ADR-0064):
 * - выносит внешние HTTPS-запросы APNs/FCM из синхронного цикла `EventDispatcher` (защита от DoS);
 * - при активном ПК (`nodus:presence:online:<uid>`) придерживает Web Push (grace period);
 * - при `WEB_PUSH_ENABLED=false` (I11) не создаёт соединение с Redis и работает как no-op;
 * - постановка и чтение presence best-effort: сбой Redis не ломает WS и не теряет пуши.
 */
@Injectable()
export class WebPushQueue implements OnModuleDestroy {
  private readonly connection: Redis | null = null;
  private readonly queue: Queue<WebPushJobData> | null = null;

  constructor(
    private readonly logger: PinoLogger,
    @Optional() @Inject(REDIS_CLIENT) private readonly sharedRedis?: Redis,
  ) {
    this.logger.setContext(WebPushQueue.name);
    if (!readWebPushRuntimeConfig().enabled) return;
    const url = process.env.REDIS_URL;
    if (!url) return;
    this.connection = createRedisClient(url, 'api:bull:notification-web-push', {
      maxRetriesPerRequest: null,
    });
    this.queue = new Queue(WEB_PUSH_QUEUE, {
      connection: this.connection,
      prefix: WEB_PUSH_QUEUE_PREFIX,
    });
    if (typeof this.queue.on === 'function') {
      this.queue.on('error', (error) => {
        this.logger.warn({ err: error }, 'Ошибка Redis-соединения очереди Web Push');
      });
    }
  }

  /** Возвращает `true`, если Web Push активен и очередь BullMQ инициализирована. */
  isConfigured(): boolean {
    return this.queue !== null;
  }

  /** Ставит задачу доставки Web Push в очередь (no-op при выключенном `WEB_PUSH_ENABLED`). */
  async enqueue(input: string | WebPushEnqueueItem, attempt: number): Promise<void> {
    if (!this.queue) return;
    const item = normalizeItem(input);
    const online = item.userId ? await this.findOnlineUsers([item.userId]) : new Set<string>();
    const delay = computeWebPushDelayMs(item, item.userId ? online.has(item.userId) : false);
    try {
      await this.queue.add(
        'deliver',
        { notificationId: item.notificationId, attempt },
        {
          jobId: `wpush-${item.notificationId}-${attempt}`,
          ...(delay > 0 ? { delay } : {}),
          attempts: 2,
          backoff: { type: 'exponential', delay: 3_000 },
          removeOnComplete: true,
          removeOnFail: 200,
        },
      );
    } catch (error) {
      this.logger.warn(
        { notificationId: item.notificationId, err: error },
        'Постановка Web Push в очередь не удалась (не критично)',
      );
    }
  }

  /** Ставит пачку задач доставки Web Push одним `MGET` + `addBulk` с индивидуальным `delay` (#1624). */
  async enqueueBatch(
    inputs: ReadonlyArray<string | WebPushEnqueueItem>,
    attempt: number,
  ): Promise<void> {
    if (!this.queue || inputs.length === 0) return;
    const items = inputs.map(normalizeItem);
    const userIds = items.map((i) => i.userId).filter((uid): uid is string => Boolean(uid));
    const online = userIds.length > 0 ? await this.findOnlineUsers(userIds) : new Set<string>();
    try {
      await this.queue.addBulk(
        items.map((item) => {
          const delay = computeWebPushDelayMs(item, item.userId ? online.has(item.userId) : false);
          return {
            name: 'deliver',
            data: { notificationId: item.notificationId, attempt },
            opts: {
              jobId: `wpush-${item.notificationId}-${attempt}`,
              ...(delay > 0 ? { delay } : {}),
              attempts: 2,
              backoff: { type: 'exponential', delay: 3_000 },
              removeOnComplete: true,
              removeOnFail: 200,
            },
          };
        }),
      );
    } catch (error) {
      this.logger.warn(
        { count: items.length, err: error },
        'Пакетная постановка Web Push в очередь не удалась (не критично)',
      );
    }
  }

  /** Одним `MGET` с коротким таймаутом узнаёт, кто из пользователей сейчас `online` за ПК (fail-open). */
  private async findOnlineUsers(userIds: readonly string[]): Promise<Set<string>> {
    const result = new Set<string>();
    if (!this.sharedRedis || this.sharedRedis.status !== 'ready') return result;
    const unique = [...new Set(userIds)];
    if (unique.length === 0) return result;
    const keys = unique.map((uid) => `${PRESENCE_ONLINE_KEY_PREFIX}${uid}`);
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const values = await Promise.race([
        this.sharedRedis.mget(...keys),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), WEB_PUSH_PRESENCE_TIMEOUT_MS);
        }),
      ]);
      if (!values) return result;
      for (let i = 0; i < unique.length; i += 1) {
        if (values[i] !== null && values[i] !== undefined) {
          result.add(unique[i]!);
        }
      }
    } catch {
      // Fail-open: недоступность Redis не блокирует и не теряет Web Push.
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
    return result;
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue?.close();
    this.connection?.disconnect();
  }
}
