import {
  Inject,
  Injectable,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';
import type { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';
import type { DomainEvent } from '@nodus/contracts';

import { PrismaService } from '../database/prisma.service.js';
import { isWorkersDisabled } from '../redis/bullmq-helpers.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';
import {
  acquireDispatcherLock,
  areAllEventsDeferred,
  awaitWithTimeout,
  collectDeferredRetryIds,
  collectDispatcherHandlers,
  computeDispatcherRetryDelayMs,
  DISPATCHER_BATCH_SIZE,
  DISPATCHER_MAX_DRAIN_BATCHES,
  DISPATCHER_MAX_EXCLUDED_PER_QUERY,
  DISPATCHER_MAX_RETRIES_TRACKED,
  DISPATCHER_POISON_ATTEMPTS,
  DISPATCHER_POLL_INTERVAL_MS,
  DISPATCHER_SHUTDOWN_WAIT_MS,
  isCriticalHandler,
  isPrismaFkError,
  isRetryForeverError,
  type DispatcherHandlerInstance,
  type DispatcherRetryState,
} from './event-dispatcher.config.js';

/**
 * Диспетчер outbox: поллер читает неопубликованные события из `events` по `seq ASC` (I7)
 * и вызывает подписанные обработчики (`static readonly eventType` / `eventTypes`, #952).
 *
 * Доставка at-least-once с прогрессом ПО ОБРАБОТЧИКУ (`event_deliveries`, AUD-012):
 * успешный обработчик не перевызывается при падении соседа; после `POISON_ATTEMPTS`
 * падающий обработчик снимается с повторов (кроме критичных `static critical = true`,
 * W1-17, и ошибок с `retryForever: true`, #1108). Ошибки `P2003` из бизнес-логики
 * обработчика НЕ перехватываются как удаление события (W1-02).
 */
@Injectable()
export class EventDispatcher implements OnModuleInit, OnModuleDestroy {
  private readonly handlers = new Map<string, DispatcherHandlerInstance[]>();
  private readonly criticalHandlersByType = new Map<string, string[]>();
  private readonly retries = new Map<string, DispatcherRetryState>();
  private timer: NodeJS.Timeout | null = null;
  /** Прерывание активного drain-цикла при graceful shutdown. */
  private stopDrain = false;
  /** Признак окончательной остановки модуля (не сбрасывается после `onModuleDestroy`). */
  private destroyed = false;
  /** In-flight проход: конкурентный вызов ждёт чужой проход и стартует свой (#212). */
  private pass: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly discovery: DiscoveryService,
    private readonly logger: PinoLogger,
    @Optional() @Inject(REDIS_CLIENT) private readonly redis?: Redis,
  ) {
    this.logger.setContext(EventDispatcher.name);
  }

  onModuleInit(): void {
    this.registerHandlers();
    if (isWorkersDisabled()) return;
    this.timer = setInterval(() => {
      if (!this.pass) {
        void this.dispatchPending().catch((err) =>
          this.logger.error({ err }, 'Outbox poll pass failed'),
        );
      }
    }, DISPATCHER_POLL_INTERVAL_MS);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    this.destroyed = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.stopDrain = true;
    if (this.pass) await awaitWithTimeout(this.pass, DISPATCHER_SHUTDOWN_WAIT_MS);
  }

  /** Ненакапливающееся пробуждение диспетчера (для `RedisStreamPublisher`, W1-07):
   *  пропускает вызов при shutdown, активном `pass` или если все запрошенные события на бэкоффе. */
  wakeUp(eventIds?: readonly string[]): void {
    if (this.destroyed || this.pass !== null) return;
    if (areAllEventsDeferred(this.retries, eventIds, Date.now())) return;
    void this.dispatchPending().catch((err) =>
      this.logger.error({ err }, 'Outbox wake-up pass failed'),
    );
  }

  /** Имена критичных обработчиков по типу события (для синхронизации с `RedisStreamPublisher`, W1-07). */
  getCriticalHandlers(eventType: string): readonly string[] {
    return this.criticalHandlersByType.get(eventType) ?? [];
  }

  /** Регистрация обработчиков по `static readonly eventType` / `eventTypes` (#952). */
  private registerHandlers(): void {
    const { handlers, criticalByType } = collectDispatcherHandlers(this.discovery.getProviders());
    for (const [type, list] of handlers) this.handlers.set(type, list);
    for (const [type, list] of criticalByType) this.criticalHandlersByType.set(type, list);
  }

  /** Один проход диспетчеризации (используется также в тестах): конкурентный вызов
   *  дожидается in-flight прохода и запускает свой, никогда не возвращаясь «пустым». */
  async dispatchPending(): Promise<void> {
    while (this.pass) await this.pass.catch(() => {});
    this.stopDrain = false;
    this.pass = this.runPass();
    try {
      await this.pass;
    } finally {
      this.pass = null;
    }
  }

  /** Drain-цикл (#1278): под межпроцессным замком выгребает до `DISPATCHER_MAX_DRAIN_BATCHES` батчей. */
  private async runPass(): Promise<void> {
    const releaseLock = await acquireDispatcherLock(this.redis);
    if (!releaseLock) return; // Другая реплика сейчас ведёт проход (W1-17).
    try {
      const failedInPass = new Set<string>();
      for (let batchIndex = 0; batchIndex < DISPATCHER_MAX_DRAIN_BATCHES; batchIndex += 1) {
        if (this.stopDrain) break;
        const excluded = [
          ...new Set([...collectDeferredRetryIds(this.retries, Date.now()), ...failedInPass]),
        ].slice(0, DISPATCHER_MAX_EXCLUDED_PER_QUERY);
        const pending = await this.prisma.event.findMany({
          where: {
            publishedAt: null,
            ...(excluded.length > 0 ? { id: { notIn: excluded } } : {}),
          },
          orderBy: { seq: 'asc' },
          take: DISPATCHER_BATCH_SIZE,
        });
        if (pending.length === 0) break;

        const deliveredByEvent = await this.loadDeliveredMap(pending);
        const completedIds: string[] = [];

        for (const row of pending) {
          const event = row as unknown as DomainEvent;
          const handlers = this.handlers.get(event.type) ?? [];
          if (handlers.length === 0) {
            completedIds.push(event.id);
            this.retries.delete(event.id);
            continue;
          }
          const done = await this.dispatchOne(
            event,
            handlers,
            deliveredByEvent?.get(event.id) ?? null,
          );
          if (done) completedIds.push(event.id);
          else failedInPass.add(event.id);
        }

        await this.markPublished(completedIds);
        if (pending.length < DISPATCHER_BATCH_SIZE || completedIds.length === 0) break;
        if (batchIndex + 1 < DISPATCHER_MAX_DRAIN_BATCHES && !this.stopDrain) {
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
      }
    } finally {
      await releaseLock();
    }
  }

  /** Пакетное чтение уже выполненных доставок `event_deliveries` для батча (1 SQL вместо N×M). */
  private async loadDeliveredMap(
    pending: ReadonlyArray<{ id: string; type: string }>,
  ): Promise<Map<string, Set<string>> | null> {
    if (typeof this.prisma.eventDelivery.findMany !== 'function') return null;
    const ids = pending
      .filter((row) => (this.handlers.get(row.type)?.length ?? 0) > 0)
      .map((r) => r.id);
    const byEvent = new Map<string, Set<string>>();
    if (ids.length === 0) return byEvent;
    for (const id of ids) byEvent.set(id, new Set());
    const rows = await this.prisma.eventDelivery.findMany({
      where: { eventId: { in: ids } },
      select: { eventId: true, handler: true },
    });
    for (const row of rows) byEvent.get(row.eventId)?.add(row.handler);
    return byEvent;
  }

  /** Помечает завершённые события батча опубликованными одним `updateMany`. */
  private async markPublished(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.prisma.event.updateMany({
      where: { id: ids.length === 1 ? ids[0]! : { in: [...ids] }, publishedAt: null },
      data: { publishedAt: new Date() },
    });
  }

  private async dispatchOne(
    event: DomainEvent,
    handlers: readonly DispatcherHandlerInstance[],
    deliveredSet: Set<string> | null,
  ): Promise<boolean> {
    const prev = this.retries.get(event.id);
    const handlerAttempts = prev?.handlerAttempts ?? new Map<string, number>();
    let retryNeeded = false;
    let minFailedAttempts = Number.POSITIVE_INFINITY;

    for (const handler of handlers) {
      const handlerId = handler.constructor.name;
      try {
        const status = await this.deliver(event, handler, deliveredSet);
        if (status === 'event_deleted') {
          this.retries.delete(event.id);
          return false;
        }
        handlerAttempts.delete(handlerId);
      } catch (error) {
        const attempts = (handlerAttempts.get(handlerId) ?? 0) + 1;
        handlerAttempts.set(handlerId, attempts);
        if (
          attempts < DISPATCHER_POISON_ATTEMPTS ||
          isCriticalHandler(handler) ||
          isRetryForeverError(error)
        ) {
          retryNeeded = true;
          if (attempts < minFailedAttempts) minFailedAttempts = attempts;
          this.logger.error(
            { eventId: event.id, type: event.type, handler: handlerId, attempts, err: error },
            'Event handler failed, will retry',
          );
          continue;
        }
        if (!(await this.settlePoisoned(event, handlerId, attempts, error))) {
          retryNeeded = true;
          if (attempts < minFailedAttempts) minFailedAttempts = attempts;
        } else {
          handlerAttempts.delete(handlerId);
        }
      }
    }

    if (retryNeeded) {
      const attemptsForDelay = Number.isFinite(minFailedAttempts) ? minFailedAttempts : 1;
      this.scheduleRetry(event, attemptsForDelay, handlerAttempts);
      return false;
    }
    this.retries.delete(event.id);
    return true;
  }

  /** Доставка одному обработчику с дедупом по (event_id, handler).
   *  `P2003` из `handler.handle` НЕ перехватывается (W1-02); `P2003` ловится только при записи `eventDelivery`. */
  private async deliver(
    event: DomainEvent,
    handler: DispatcherHandlerInstance,
    deliveredSet: Set<string> | null,
  ): Promise<'delivered' | 'event_deleted'> {
    const handlerId = handler.constructor.name;
    if (deliveredSet !== null) {
      if (deliveredSet.has(handlerId)) return 'delivered';
    } else {
      const delivered = await this.prisma.eventDelivery.findUnique({
        where: { eventId_handler: { eventId: event.id, handler: handlerId } },
      });
      if (delivered) return 'delivered';
    }
    await handler.handle(event);
    try {
      await this.prisma.eventDelivery.createMany({
        data: [{ eventId: event.id, handler: handlerId }],
        skipDuplicates: true,
      });
    } catch (deliveryError) {
      if (isPrismaFkError(deliveryError)) {
        this.logger.debug(
          { eventId: event.id, type: event.type, handler: handlerId },
          'Event row deleted concurrently',
        );
        return 'event_deleted';
      }
      throw deliveryError;
    }
    deliveredSet?.add(handlerId);
    return 'delivered';
  }

  /** Потолок попыток обработчика (AUD-012): error-лог и фиксация в `event_deliveries`. */
  private async settlePoisoned(
    event: DomainEvent,
    handlerId: string,
    attempts: number,
    error: unknown,
  ): Promise<boolean> {
    this.logger.error(
      { eventId: event.id, type: event.type, handler: handlerId, attempts, err: error },
      'Event handler keeps failing (poison), giving up for this handler',
    );
    try {
      await this.prisma.eventDelivery.createMany({
        data: [{ eventId: event.id, handler: handlerId }],
        skipDuplicates: true,
      });
      return true;
    } catch (settleError) {
      if (isPrismaFkError(settleError)) return true;
      this.logger.error(
        { eventId: event.id, type: event.type, handler: handlerId, err: settleError },
        'Failed to settle poisoned handler, will retry',
      );
      return false;
    }
  }

  /** Событие остаётся неопубликованным — повтор позже с ограничением размера `retries` (W1-17). */
  private scheduleRetry(
    event: DomainEvent,
    attempts: number,
    handlerAttempts: Map<string, number>,
  ): void {
    if (!this.retries.has(event.id) && this.retries.size >= DISPATCHER_MAX_RETRIES_TRACKED) {
      const oldestKey = this.retries.keys().next().value;
      if (oldestKey !== undefined) this.retries.delete(oldestKey);
    }
    this.retries.set(event.id, {
      attempts,
      retryAt: Date.now() + computeDispatcherRetryDelayMs(attempts),
      handlerAttempts,
    });
  }
}
