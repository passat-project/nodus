import { describe, expect, it, vi } from 'vitest';
import type { DomainEvent } from '@nodus/contracts';

import type { PrismaService } from '../database/prisma.service.js';
import { acquireDispatcherLock } from './event-dispatcher.config.js';
import { EventDispatcher } from './event-dispatcher.js';

const BASE_EVENT = {
  id: 'e1',
  type: 'task.created',
  actorId: null,
  payload: { id: 't1' },
  createdAt: new Date().toISOString(),
} as unknown as DomainEvent;

/** Тестовый обработчик событий `task.created` для проверки пакетного режима диспетчера. */
class BatchTaskHandler {
  static readonly eventType = 'task.created';
  handle = vi.fn().mockResolvedValue(undefined);
}

/** Создаёт мок Prisma с поддержкой пакетного `eventDelivery.findMany` и управляемой очередью. */
function createBatchPrisma(events: () => DomainEvent[]) {
  const delivered = new Map<string, Set<string>>();
  return {
    event: {
      findMany: vi.fn().mockImplementation(async () => events()),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    eventDelivery: {
      findMany: vi
        .fn()
        .mockImplementation(async ({ where }: { where: { eventId: { in: string[] } } }) => {
          const rows: Array<{ eventId: string; handler: string }> = [];
          for (const eventId of where.eventId.in) {
            for (const handler of delivered.get(eventId) ?? []) {
              rows.push({ eventId, handler });
            }
          }
          return rows;
        }),
      findUnique: vi.fn().mockResolvedValue(null),
      createMany: vi
        .fn()
        .mockImplementation(
          async ({ data }: { data: Array<{ eventId: string; handler: string }> }) => {
            for (const row of data) {
              const set = delivered.get(row.eventId) ?? new Set<string>();
              set.add(row.handler);
              delivered.set(row.eventId, set);
            }
            return { count: data.length };
          },
        ),
    },
  };
}

/** Инициализирует `EventDispatcher` без фонового таймера для детерминированных тестов. */
function createDispatcher(handlers: object[], prisma: ReturnType<typeof createBatchPrisma>) {
  const discovery = { getProviders: () => handlers.map((instance) => ({ instance })) };
  const logger = { setContext: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() };
  const dispatcher = new EventDispatcher(
    prisma as unknown as PrismaService,
    discovery as never,
    logger as never,
  );
  dispatcher.onModuleInit();
  void dispatcher.onModuleDestroy();
  return { dispatcher, prisma };
}

describe('EventDispatcher: пакетный дедуп и drain-цикл (#1278)', () => {
  it('пакетный дедуп и пакетная пометка publishedAt (вкл. события без подписчиков)', async () => {
    const handler = new BatchTaskHandler();
    const batch = [
      { ...BASE_EVENT, id: 'e1', type: 'task.created' },
      { ...BASE_EVENT, id: 'e2', type: 'notification.dispatch_batch' },
      { ...BASE_EVENT, id: 'e3', type: 'task.created' },
    ];
    const { dispatcher, prisma } = createDispatcher(
      [handler],
      createBatchPrisma(() => batch),
    );
    await dispatcher.dispatchPending();

    // Один запрос findMany только для событий с обработчиками (`e1`, `e3`).
    expect(prisma.eventDelivery.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.eventDelivery.findMany).toHaveBeenCalledWith({
      where: { eventId: { in: ['e1', 'e3'] } },
      select: { eventId: true, handler: true },
    });
    expect(prisma.eventDelivery.findUnique).not.toHaveBeenCalled();
    expect(handler.handle).toHaveBeenCalledTimes(2);
    // Все 3 события (включая `notification.dispatch_batch` без хендлеров) закрыты одним updateMany.
    expect(prisma.event.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.event.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['e1', 'e2', 'e3'] }, publishedAt: null },
      data: { publishedAt: expect.any(Date) },
    });
  });

  it('drain-цикл выгребает несколько полных батчей за один проход и не зацикливается при нулевом прогрессе', async () => {
    const fullPage = Array.from({ length: 100 }, (_, i) => ({
      ...BASE_EVENT,
      id: `b-${i}`,
      type: 'notification.dispatch_batch',
    }));
    const tailPage = [{ ...BASE_EVENT, id: 'b-tail', type: 'notification.dispatch_batch' }];
    let call = 0;
    const { dispatcher, prisma } = createDispatcher(
      [],
      createBatchPrisma(() => (call++ === 0 ? fullPage : tailPage)),
    );
    await dispatcher.dispatchPending();
    expect(prisma.event.findMany).toHaveBeenCalledTimes(2);
    expect(prisma.event.updateMany).toHaveBeenCalledTimes(2);

    // Если все 100 событий батча упали — цикл немедленно останавливается на 1-й странице.
    const failing = new BatchTaskHandler();
    failing.handle.mockRejectedValue(new Error('down'));
    const failPage = Array.from({ length: 100 }, (_, i) => ({
      ...BASE_EVENT,
      id: `f-${i}`,
      type: 'task.created',
    }));
    const failSetup = createDispatcher(
      [failing],
      createBatchPrisma(() => failPage),
    );
    await failSetup.dispatcher.dispatchPending();
    expect(failSetup.prisma.event.findMany).toHaveBeenCalledTimes(1);
    expect(failSetup.prisma.event.updateMany).not.toHaveBeenCalled();
  });

  it('упавшее событие исключается из следующих страниц того же drain-прохода (не сжигает FREE_RETRIES за 1 мс)', async () => {
    const failing = new BatchTaskHandler();
    failing.handle.mockRejectedValue(new Error('transient'));
    const page1 = [
      { ...BASE_EVENT, id: 'fail-1', type: 'task.created' },
      ...Array.from({ length: 99 }, (_, i) => ({
        ...BASE_EVENT,
        id: `ok-${i}`,
        type: 'notification.dispatch_batch',
      })),
    ];
    let call = 0;
    const prisma = createBatchPrisma(() => (call++ === 0 ? page1 : []));
    const { dispatcher } = createDispatcher([failing], prisma);

    await dispatcher.dispatchPending();

    expect(failing.handle).toHaveBeenCalledTimes(1);
    expect(prisma.event.findMany).toHaveBeenCalledTimes(2);
    // Вторая страница drain-прохода явно исключила упавшее событие `fail-1`.
    expect(prisma.event.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { publishedAt: null, id: { notIn: ['fail-1'] } },
      }),
    );
  });

  it('wakeUp не запускает проход после onModuleDestroy и схлопывается при активном pass', async () => {
    const prisma = createBatchPrisma(() => []);
    const { dispatcher } = createDispatcher([], prisma);
    // createDispatcher уже вызвал onModuleDestroy → destroyed === true.
    dispatcher.wakeUp(['e-1']);
    await Promise.resolve();
    expect(prisma.event.findMany).not.toHaveBeenCalled();

    // На живом диспетчере без onModuleDestroy wakeUp запускает ровно один проход.
    const live = new EventDispatcher(
      prisma as unknown as PrismaService,
      { getProviders: () => [] } as never,
      { setContext: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() } as never,
    );
    live.wakeUp(['e-2']);
    live.wakeUp(['e-2']);
    await vi.waitFor(() => expect(prisma.event.findMany).toHaveBeenCalledTimes(1));
  });

  it('acquireDispatcherLock: отдаёт release при OK, null при занятом замке и fail-open при сбое Redis', async () => {
    const set = vi.fn();
    const evalFn = vi.fn(async () => 1);
    const fakeRedis = { status: 'ready', set, eval: evalFn } as never;

    set.mockResolvedValueOnce('OK');
    const release = await acquireDispatcherLock(fakeRedis);
    expect(release).not.toBeNull();
    await release!();
    expect(evalFn).toHaveBeenCalledTimes(1);

    set.mockResolvedValueOnce(null);
    expect(await acquireDispatcherLock(fakeRedis)).toBeNull();

    set.mockRejectedValueOnce(new Error('redis down'));
    const failOpen = await acquireDispatcherLock(fakeRedis);
    expect(failOpen).not.toBeNull();
    await failOpen!();
  });
});
