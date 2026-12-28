import { Inject, Injectable, Optional } from '@nestjs/common';
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import type { Redis } from 'ioredis';
import { Prisma } from '../../generated/prisma/client.js';
import { DOMAIN_EVENTS_STREAM, type RealtimeEnvelope } from '@nodus/contracts';

import { PrismaService } from '../database/prisma.service.js';
import { ORIGIN_TAB_PAYLOAD_KEY } from '../http/client-tab-context.js';
import { isWorkersDisabled } from '../redis/bullmq-helpers.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';
import {
  awaitWithTimeout,
  CRITICAL_DELIVERY_BEFORE_FANOUT_EVENTS,
  DISPATCHER_SHUTDOWN_WAIT_MS,
} from './event-dispatcher.config.js';
import { EventDispatcher } from './event-dispatcher.js';

/** Период опроса outbox: бюджет p95 доставки <200 мс (НФТ #104). */
const POLL_INTERVAL_MS = 50;
/** Страница чтения: 500 сообщ/мин пик — с запасом на пачки правок/прочтений. */
const BATCH_LIMIT = 200;
/** Потолок длины стрима Redis (ограничение RAM даже при пакетных событиях, #1281). */
const STREAM_MAXLEN = 10_000;
/** Таймаут выполнения `pipeline.exec()` (защита от зависания при `maxRetriesPerRequest: null`, W1-18). */
const PUBLISH_EXEC_TIMEOUT_MS = 5_000;
/** Максимум ожидания критичного обработчика перед отправкой ревокации в gateway (W1-07). */
const CRITICAL_DELIVERY_MAX_WAIT_MS = 5_000;

interface PendingEventRow {
  id: string;
  seq: bigint;
  type: string;
  payload: unknown;
  createdAt: Date;
  /** Автор действия (`events.actor_id`); null — системное событие. */
  actorId: string | null;
  /** Момент завершения всех outbox-обработчиков (для проверки готовности ревокации, W1-07). */
  publishedAt?: Date | null;
}

/**
 * Издатель realtime-фанута (#104, #100): читает хвост outbox `events` с `fanout_at IS NULL`
 * и публикует их в Redis Stream `nodus:domain:events` (consumer — WS-gateway).
 *
 * Для событий отзыва доступа (`CRITICAL_DELIVERY_BEFORE_FANOUT_EVENTS`) ждёт доставки
 * критичных security-обработчиков `EventDispatcher` (с мгновенным wake-up и потолком 5 с),
 * чтобы исключить гонку 50 мс vs 250 мс (W1-07). Проверяет `redis.status === 'ready'`,
 * таймаут и полноту `pipeline.exec()` (W1-18).
 */
@Injectable()
export class RedisStreamPublisher implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;
  private pass: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly logger: PinoLogger,
    @Optional() private readonly dispatcher?: EventDispatcher,
  ) {
    this.logger.setContext(RedisStreamPublisher.name);
  }

  async onModuleInit(): Promise<void> {
    if (isWorkersDisabled()) return;
    const marked = await this.prisma.$executeRaw(
      Prisma.sql`UPDATE events SET fanout_at = now()
                 WHERE fanout_at IS NULL
                   AND created_at < now() - interval '5 minutes'
                   AND seq <= (SELECT max(seq) FROM events)`,
    );
    this.logger.info({ marked }, 'fanout bootstrap: stale history (>5m) marked published');
    this.timer = setInterval(() => {
      if (!this.pass) void this.publishPending();
    }, POLL_INTERVAL_MS);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.pass) {
      await awaitWithTimeout(this.pass, DISPATCHER_SHUTDOWN_WAIT_MS);
    }
  }

  /** Один проход публикации (также используется интеграционными тестами). */
  async publishPending(): Promise<void> {
    while (this.pass) {
      await this.pass;
    }
    this.pass = this.runPass();
    try {
      await this.pass;
    } finally {
      this.pass = null;
    }
  }

  private async runPass(): Promise<void> {
    try {
      // Не накапливаем команды в offline-очереди ioredis при обрыве Redis (W1-18).
      if (this.redis.status !== 'ready') return;
      const rows = await this.prisma.$queryRaw<PendingEventRow[]>(
        Prisma.sql`SELECT id, seq, type, payload, created_at AS "createdAt",
                          actor_id AS "actorId", published_at AS "publishedAt"
                   FROM events
                   WHERE fanout_at IS NULL
                   ORDER BY seq ASC
                   LIMIT ${BATCH_LIMIT}`,
      );
      if (rows.length === 0) return;

      const readyRows = await this.filterReadyForFanout(rows);
      if (readyRows.length === 0) return;

      const pipeline = this.redis.multi();
      for (const row of readyRows) {
        const { payload: cleanPayload, originTabId } = extractOriginTabId(row.payload);
        const envelope: RealtimeEnvelope = {
          type: row.type,
          payload: cleanPayload,
          seq: Number(row.seq),
          ts: row.createdAt.toISOString(),
          ...(row.actorId ? { actorId: row.actorId } : {}),
          ...(originTabId ? { originTabId } : {}),
        };
        pipeline.xadd(
          DOMAIN_EVENTS_STREAM,
          'MAXLEN',
          '~',
          STREAM_MAXLEN,
          '*',
          'envelope',
          JSON.stringify(envelope),
        );
      }
      const results = await this.execWithTimeout(pipeline.exec());
      if (!results || results.length !== readyRows.length) {
        throw new Error(
          `Redis pipeline exec returned incomplete results (${results?.length ?? 'null'} of ${readyRows.length})`,
        );
      }
      const failed = results.findIndex(([err]) => err !== null);
      if (failed >= 0) {
        throw results[failed]![0];
      }
      const ids = readyRows.map((row) => row.id);
      await this.prisma.$executeRaw(
        Prisma.sql`UPDATE events SET fanout_at = now()
                   WHERE id = ANY(${ids}::uuid[]) AND fanout_at IS NULL`,
      );
    } catch (error) {
      this.logger.error({ err: error }, 'chat fanout publish failed, will retry');
    }
  }

  /** Откладывает события отзыва доступа до доставки критичных security-обработчиков (W1-07). */
  private async filterReadyForFanout(rows: PendingEventRow[]): Promise<PendingEventRow[]> {
    if (!this.dispatcher) return rows;
    const now = Date.now();
    const pendingCritical = rows.filter((row) => {
      if (row.publishedAt) return false;
      if (!CRITICAL_DELIVERY_BEFORE_FANOUT_EVENTS.has(row.type)) return false;
      if (this.dispatcher!.getCriticalHandlers(row.type).length === 0) return false;
      // Предохранитель: если критичный обработчик застрял > 5 с (напр. Redis стоп-листа упал),
      // всё равно отправляем ревокацию в gateway (там сработает in-memory watermark).
      return now - row.createdAt.getTime() < CRITICAL_DELIVERY_MAX_WAIT_MS;
    });
    if (pendingCritical.length === 0) return rows;

    const eventIds = pendingCritical.map((r) => r.id);
    const deliveries = await this.prisma.eventDelivery.findMany({
      where: { eventId: { in: eventIds } },
      select: { eventId: true, handler: true },
    });
    const deliveredByEvent = new Map<string, Set<string>>();
    for (const d of deliveries) {
      const set = deliveredByEvent.get(d.eventId) ?? new Set<string>();
      set.add(d.handler);
      deliveredByEvent.set(d.eventId, set);
    }

    const deferred = new Set<string>();
    for (const row of pendingCritical) {
      const required = this.dispatcher.getCriticalHandlers(row.type);
      const done = deliveredByEvent.get(row.id);
      if (!required.every((h) => done?.has(h))) {
        deferred.add(row.id);
      }
    }
    if (deferred.size > 0) {
      // Будим диспетчер без накопления очереди (coalescing, W1-07).
      if (typeof this.dispatcher.wakeUp === 'function') {
        this.dispatcher.wakeUp([...deferred]);
      } else {
        void this.dispatcher.dispatchPending().catch(() => undefined);
      }
    }
    return deferred.size === 0 ? rows : rows.filter((r) => !deferred.has(r.id));
  }

  /** Выполняет `pipeline.exec()` с конечным таймаутом (W1-18). */
  private async execWithTimeout(
    execPromise: Promise<[Error | null, unknown][] | null>,
  ): Promise<[Error | null, unknown][] | null> {
    let timer: NodeJS.Timeout | null = null;
    try {
      return await Promise.race([
        execPromise,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error(`Redis stream publish timed out after ${PUBLISH_EXEC_TIMEOUT_MS}ms`),
              ),
            PUBLISH_EXEC_TIMEOUT_MS,
          );
          timer.unref();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

/**
 * Извлекает служебную метку вкладки-инициатора `_originTabId` из JSONB-полезной
 * нагрузки outbox-события и возвращает очищенный payload + `originTabId` для
 * верхнего уровня `RealtimeEnvelope` (#1967).
 */
function extractOriginTabId(rawPayload: unknown): { payload: unknown; originTabId?: string } {
  if (rawPayload === null || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    return { payload: rawPayload };
  }
  const record = rawPayload as Record<string, unknown>;
  if (!(ORIGIN_TAB_PAYLOAD_KEY in record)) {
    return { payload: rawPayload };
  }
  const originTabId =
    typeof record[ORIGIN_TAB_PAYLOAD_KEY] === 'string' && record[ORIGIN_TAB_PAYLOAD_KEY].length > 0
      ? record[ORIGIN_TAB_PAYLOAD_KEY]
      : undefined;
  const clean = { ...record };
  delete clean[ORIGIN_TAB_PAYLOAD_KEY];
  return { payload: clean, originTabId };
}
