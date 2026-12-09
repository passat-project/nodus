import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';
import { PinoLogger } from 'nestjs-pino';
import type { DomainEvent } from '@nodus/contracts';

import { PrismaService } from '../database/prisma.service.js';
import { isWorkersDisabled } from '../redis/bullmq-helpers.js';
import {
  ACCESS_REVOCATION_EVENTS,
  computeDispatcherRetryDelayMs,
  DISPATCHER_BATCH_SIZE,
  DISPATCHER_MAX_DRAIN_BATCHES,
  DISPATCHER_POISON_ATTEMPTS,
  DISPATCHER_POLL_INTERVAL_MS,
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
 * падающий обработчик снимается с повторов (кроме `ACCESS_REVOCATION_EVENTS`, #866,
 * и ошибок с `retryForever: true`, #1108). Обработчики исполняются вне транзакции
 * диспетчера и обязаны быть идемпотентными. В drain-цикле (#1278) выгребаются пачки
 * до 100 событий с пакетным дедупом и `updateMany`.
 */
@Injectable()
export class EventDispatcher implements OnModuleInit, OnModuleDestroy {
  private readonly handlers = new Map<string, DispatcherHandlerInstance[]>();
  private readonly retries = new Map<string, DispatcherRetryState>();
  private timer: NodeJS.Timeout | null = null;
  /** In-flight проход: конкурентный вызов ждёт чужой проход и стартует свой (#212). */
  private pass: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly discovery: DiscoveryService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(EventDispatcher.name);
  }

  onModuleInit(): void {
    this.registerHandlers();
    // В CLI (`NODUS_WORKERS_DISABLED=1`) фоновый поллер outbox не стартуем (#1264).
    if (isWorkersDisabled()) return;
    this.timer = setInterval(() => {
      // Фоновый тик при живом проходе — пропуск, не очередь.
      if (!this.pass) {
        void this.dispatchPending().catch((err) => {
          this.logger.error({ err }, 'Outbox poll pass failed');
        });
      }
    }, DISPATCHER_POLL_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Регистрация обработчиков по `static readonly eventType` / `eventTypes` (#952). */
  private registerHandlers(): void {
    for (const wrapper of this.discovery.getProviders()) {
      const instance = wrapper.instance as DispatcherHandlerInstance | undefined;
      if (!instance || typeof instance.handle !== 'function') continue;
      const types = new Set<string>();
      if (typeof instance.constructor?.eventType === 'string') {
        types.add(instance.constructor.eventType);
      }
      const extra = instance.constructor?.eventTypes;
      for (const type of Array.isArray(extra) ? extra : []) {
        if (typeof type === 'string') types.add(type);
      }
      for (const eventType of types) {
        const list = this.handlers.get(eventType) ?? [];
        list.push(instance);
        this.handlers.set(eventType, list);
      }
    }
  }

  /** Один проход диспетчеризации (используется также в тестах): конкурентный вызов
   *  дожидается in-flight прохода и запускает свой, никогда не возвращаясь «пустым». */
  async dispatchPending(): Promise<void> {
    while (this.pass) await this.pass.catch(() => {});
    this.pass = this.runPass();
    try {
      await this.pass;
    } finally {
      this.pass = null;
    }
  }

  /** Drain-цикл (#1278): выгребает до `DISPATCHER_MAX_DRAIN_BATCHES` батчей подряд
   *  с уступкой event loop, пакетным чтением `event_deliveries` и `updateMany`. */
  private async runPass(): Promise<void> {
    // Упавшие в текущем проходе события повторяем со следующих тиков (250 мс, #1278).
    const failedInPass = new Set<string>();
    for (let batchIndex = 0; batchIndex < DISPATCHER_MAX_DRAIN_BATCHES; batchIndex += 1) {
      const excluded = [...new Set([...this.deferredIds(Date.now()), ...failedInPass])];
      const pending = await this.prisma.event.findMany({
        where: { publishedAt: null, ...(excluded.length > 0 ? { id: { notIn: excluded } } : {}) },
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
      if (batchIndex + 1 < DISPATCHER_MAX_DRAIN_BATCHES) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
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

  /** Id событий, чей бэкофф ещё не истёк (исключаются из выборки). */
  private deferredIds(now: number): string[] {
    const ids: string[] = [];
    for (const [id, state] of this.retries) {
      if (state.retryAt > now) ids.push(id);
    }
    return ids;
  }

  private async dispatchOne(
    event: DomainEvent,
    handlers: readonly DispatcherHandlerInstance[],
    deliveredSet: Set<string> | null,
  ): Promise<boolean> {
    const prev = this.retries.get(event.id);
    const handlerAttempts = prev?.handlerAttempts ?? new Map<string, number>();
    let retryNeeded = false;
    let maxFailedAttempts = 0;

    for (const handler of handlers) {
      const handlerId = handler.constructor.name;
      try {
        await this.deliver(event, handler, deliveredSet);
        handlerAttempts.delete(handlerId);
      } catch (error) {
        if (isPrismaFkError(error)) {
          this.logger.debug(
            { eventId: event.id, type: event.type, handler: handlerId },
            'Event row deleted concurrently, skip dispatch',
          );
          this.retries.delete(event.id);
          return false;
        }
        const attempts = (handlerAttempts.get(handlerId) ?? 0) + 1;
        handlerAttempts.set(handlerId, attempts);
        // Ошибка с `retryForever` — временная недоступность внешней очереди (Redis):
        // событие нельзя снимать с повторов, иначе задание теряется (#1108).
        if (
          attempts < DISPATCHER_POISON_ATTEMPTS ||
          ACCESS_REVOCATION_EVENTS.has(event.type) ||
          isRetryForeverError(error)
        ) {
          retryNeeded = true;
          if (attempts > maxFailedAttempts) maxFailedAttempts = attempts;
          this.logger.error(
            { eventId: event.id, type: event.type, handler: handlerId, attempts, err: error },
            'Event handler failed, will retry',
          );
          continue;
        }
        if (!(await this.settlePoisoned(event, handlerId, attempts, error))) {
          retryNeeded = true;
          if (attempts > maxFailedAttempts) maxFailedAttempts = attempts;
        } else {
          handlerAttempts.delete(handlerId);
        }
      }
    }

    if (retryNeeded) {
      this.scheduleRetry(event, maxFailedAttempts || 1, handlerAttempts);
      return false;
    }
    this.retries.delete(event.id);
    return true;
  }

  /** Доставка одному обработчику с дедупом по (event_id, handler). */
  private async deliver(
    event: DomainEvent,
    handler: DispatcherHandlerInstance,
    deliveredSet: Set<string> | null,
  ): Promise<void> {
    const handlerId = handler.constructor.name;
    if (deliveredSet !== null) {
      if (deliveredSet.has(handlerId)) return;
    } else {
      const delivered = await this.prisma.eventDelivery.findUnique({
        where: { eventId_handler: { eventId: event.id, handler: handlerId } },
      });
      if (delivered) return;
    }
    await handler.handle(event);
    await this.prisma.eventDelivery.createMany({
      data: [{ eventId: event.id, handler: handlerId }],
      skipDuplicates: true,
    });
    deliveredSet?.add(handlerId);
  }

  /** Потолок попыток обработчика (AUD-012): error-лог и фиксация в `event_deliveries`,
   *  чтобы дедуп больше не звал этот обработчик; `false` — фиксация не удалась, повторим. */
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

  /** Событие остаётся неопубликованным — повтор позже (с бэкоффом). */
  private scheduleRetry(
    event: DomainEvent,
    attempts: number,
    handlerAttempts: Map<string, number>,
  ): void {
    this.retries.set(event.id, {
      attempts,
      retryAt: Date.now() + computeDispatcherRetryDelayMs(attempts),
      handlerAttempts,
    });
  }
}
