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
  type DispatcherHandlerInstance,
  type DispatcherRetryState,
} from './event-dispatcher.config.js';

/**
 * Диспетчер outbox: поллер читает неопубликованные события из `events` по `seq ASC` (I7)
 * и вызывает подписанные обработчики (`static readonly eventType` / `eventTypes`, #952).
 *
 * Доставка at-least-once с прогрессом ПО ОБРАБОТЧИКУ (`event_deliveries`, AUD-012):
 * успешный обработчик не перевызывается при падении соседа; после `POISON_ATTEMPTS`
 * падающий обработчик снимается с повторов (кроме `ACCESS_REVOCATION_EVENTS`, #866).
 * Обработчики исполняются вне транзакции диспетчера и обязаны быть идемпотентными.
 * В drain-цикле (#1278) выгребаются пачки до 100 событий с пакетным дедупом и `updateMany`.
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
    // В CLI (`NODUS_WORKERS_DISABLED=1`) фоновый поллер outbox не стартуем, чтобы
    // не вступать в гонку с основным API-процессом (#1264).
    if (isWorkersDisabled()) return;
    this.timer = setInterval(() => {
      // Фоновый тик при живом проходе — пропуск, не очередь.
      if (!this.pass) void this.dispatchPending();
    }, DISPATCHER_POLL_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
    }
  }

  /** Регистрация обработчиков: провайдеры со `static readonly eventType`
   *  и/или `static readonly eventTypes` (несколько типов, #952). */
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

  /** Один проход диспетчеризации (также используется интеграционными
   *  тестами). Проходы не накладываются, но конкурентный вызов ДОЖИДАЕТСЯ
   *  чужого прохода и стартует свой — вызов никогда не «пустой». */
  async dispatchPending(): Promise<void> {
    while (this.pass) {
      await this.pass.catch(() => {}); // чужой проход упал — свой всё равно стартует
    }
    this.pass = this.runPass();
    try {
      await this.pass;
    } finally {
      this.pass = null;
    }
  }

  /**
   * Проход диспетчеризации с drain-циклом (#1278): пока приходят полные страницы
   * (и есть прогресс), выгребает до `MAX_DRAIN_BATCHES_PER_PASS` батчей подряд с
   * `setImmediate`-уступкой event loop между страницами, пакетным чтением дедупа
   * `event_deliveries` и пакетной пометкой `publishedAt`.
   */
  private async runPass(): Promise<void> {
    // События, упавшие в текущем проходе, не повторяем мгновенно внутри drain-цикла —
    // их FREE_RETRIES отработают на следующих тиках поллера (250 мс), не сгорая за 1 мс (#1278).
    const failedInPass = new Set<string>();
    for (let batchIndex = 0; batchIndex < DISPATCHER_MAX_DRAIN_BATCHES; batchIndex += 1) {
      const excluded = [...new Set([...this.deferredIds(Date.now()), ...failedInPass])];
      const pending = await this.prisma.event.findMany({
        where: { publishedAt: null, ...(excluded.length > 0 ? { id: { notIn: excluded } } : {}) },
        // Детерминированный порядок (I7): глобальная последовательность БД.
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

      // Стоп drain-цикла при неполной странице или нулевом прогрессе (все события ушли в ретрай).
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

  /** Помечает завершённые события батча опубликованными одним `updateMany` (идемпотентно при удалении). */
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
        if ((error as { code?: string }).code === 'P2003') {
          // Строка события удалена конкурентно — FK доставки не на что ссылаться: пропускаем тихо.
          this.logger.debug(
            { eventId: event.id, type: event.type, handler: handlerId },
            'Event row deleted concurrently, skip dispatch',
          );
          this.retries.delete(event.id);
          return false;
        }
        const attempts = (handlerAttempts.get(handlerId) ?? 0) + 1;
        handlerAttempts.set(handlerId, attempts);
        // Ошибка с `retryForever` — недоступность внешней очереди (Redis):
        // событие нельзя снимать с повторов, иначе задание правил теряется
        // без следа (#1108). Прочие сбои обработчика по-прежнему poison.
        const retryForever = (error as { retryForever?: boolean }).retryForever === true;
        if (
          attempts < DISPATCHER_POISON_ATTEMPTS ||
          ACCESS_REVOCATION_EVENTS.has(event.type) ||
          retryForever
        ) {
          retryNeeded = true;
          if (attempts > maxFailedAttempts) maxFailedAttempts = attempts;
          this.logger.error(
            { eventId: event.id, type: event.type, handler: handlerId, attempts, err: error },
            'Event handler failed, will retry',
          );
          continue;
        }
        // Потолок попыток для конкретного обработчика (AUD-012, DATA-10).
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
      if (deliveredSet.has(handlerId)) return; // пакетный дедуп по event id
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

  /** Потолок попыток обработчика (AUD-012): error-запись для разбора и
   *  фиксация доставки в `event_deliveries` — дедуп больше не позовёт этот
   *  обработчик, а событие сможет стать published (отдельной dead-letter-
   *  таблицы нет — разбор по логу и паре event_id–handler в доставках).
   *  false — фиксацию не удалось записать, событие повторим. */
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
      // Строку события удалили конкурентно — фиксировать нечего.
      if ((settleError as { code?: string }).code === 'P2003') return true;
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
