import { describe, expect, it, vi } from 'vitest';
import { DIRECTORY_EVENTS, type DomainEvent } from '@nodus/contracts';

import type { PrismaService } from '../database/prisma.service.js';
import { DISPATCHER_POISON_ATTEMPTS } from './event-dispatcher.config.js';
import { EventDispatcher } from './event-dispatcher.js';

const EVENT = {
  id: 'e1',
  type: 'task.created',
  actorId: null,
  payload: { id: 't1' },
  createdAt: new Date().toISOString(),
} as unknown as DomainEvent;

/** Базовая заглушка обработчика событий для unit-тестов диспетчера. */
class BaseHandler {
  handle = vi.fn().mockResolvedValue(undefined);
}

class TestHandler extends BaseHandler {
  static readonly eventType = 'task.created';
}
class RetryForeverHandler extends BaseHandler {
  static readonly eventType = 'task.created';
}
class SecondHandler extends BaseHandler {
  static readonly eventType = 'task.created';
}
class ThirdHandler extends BaseHandler {
  static readonly eventType = 'task.created';
}
class DeactivatedHandler extends BaseHandler {
  static readonly eventType = DIRECTORY_EVENTS.USER_DEACTIVATED;
  static readonly critical = true;
}
class RoleAccessHandler extends BaseHandler {
  static readonly eventType = DIRECTORY_EVENTS.ROLE_ACCESS_CHANGED;
  static readonly critical = true;
}
class UserUpdatedHandler extends BaseHandler {
  static readonly eventType = DIRECTORY_EVENTS.USER_UPDATED;
  static readonly critical = true;
}
/** Вторичный не-критичный обработчик на широком USER_UPDATED (W1-17). */
class SecondaryUserUpdatedHandler extends BaseHandler {
  static readonly eventType = DIRECTORY_EVENTS.USER_UPDATED;
}
/** Группа типов одним классом (#952, O1): дедуп слияния `eventType` и `eventTypes`. */
class GroupHandler extends BaseHandler {
  static readonly eventType = 'task.updated';
  static readonly eventTypes = ['task.updated', 'task.deleted'] as const;
}

/** Создаёт мок Prisma для `events` и `event_deliveries`. */
function createPrisma(options: { delivered?: Set<string>; events?: () => DomainEvent[] } = {}) {
  const delivered = options.delivered ?? new Set<string>();
  return {
    event: {
      findMany: vi.fn(async () => (options.events ? options.events() : [EVENT])),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    eventDelivery: {
      findMany: vi.fn(async ({ where }: { where: { eventId: { in: string[] } } }) =>
        where.eventId.in.flatMap((eventId) =>
          [...delivered].map((handler) => ({ eventId, handler })),
        ),
      ),
      findUnique: vi.fn(async ({ where }) =>
        delivered.has(where.eventId_handler.handler) ? { id: 1 } : null,
      ),
      createMany: vi.fn(async ({ data }) => {
        for (const row of data) delivered.add(row.handler);
        return { count: 1 };
      }),
    },
  };
}

/** Инициализирует `EventDispatcher` с заданными обработчиками (без фонового таймера). */
function createDispatcher(handlers: object[], prisma = createPrisma()) {
  const discovery = { getProviders: () => handlers.map((instance) => ({ instance })) };
  const logger = { setContext: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() };
  const dispatcher = new EventDispatcher(
    prisma as unknown as PrismaService,
    discovery as never,
    logger as never,
  );
  dispatcher.onModuleInit();
  void dispatcher.onModuleDestroy();
  return { dispatcher, prisma, logger };
}

/** Выполняет `count` последовательных проходов диспетчера. */
async function dispatchTimes(dispatcher: EventDispatcher, count: number): Promise<void> {
  for (let i = 0; i < count; i += 1) await dispatcher.dispatchPending();
}

describe('EventDispatcher', () => {
  it('доставляет событие подписанному обработчику и помечает published', async () => {
    const handler = new TestHandler();
    const { dispatcher, prisma } = createDispatcher([handler]);
    await dispatcher.dispatchPending();
    expect(handler.handle).toHaveBeenCalledWith(EVENT);
    expect(prisma.eventDelivery.createMany).toHaveBeenCalledWith({
      data: [{ eventId: 'e1', handler: 'TestHandler' }],
      skipDuplicates: true,
    });
    expect(prisma.event.updateMany).toHaveBeenCalledWith({
      where: { id: 'e1', publishedAt: null },
      data: { publishedAt: expect.any(Date) },
    });
  });

  it('выборка — по seq, детерминированно', async () => {
    const { dispatcher, prisma } = createDispatcher([new TestHandler()]);
    await dispatcher.dispatchPending();
    expect(prisma.event.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { publishedAt: null }, orderBy: { seq: 'asc' } }),
    );
  });

  it('eventTypes: группа типов подписывает один обработчик, дубль с eventType не плодит доставку', async () => {
    const handler = new GroupHandler();
    const { dispatcher, prisma } = createDispatcher(
      [handler],
      createPrisma({ events: () => [{ ...EVENT, type: 'task.deleted' }] }),
    );
    await dispatcher.dispatchPending();
    expect(handler.handle).toHaveBeenCalledTimes(1);
    expect(prisma.eventDelivery.createMany).toHaveBeenCalledWith({
      data: [{ eventId: 'e1', handler: 'GroupHandler' }],
      skipDuplicates: true,
    });
  });

  it('дедупликация: уже доставленное обработчику событие не вызывает его повторно', async () => {
    const handler = new TestHandler();
    const { dispatcher } = createDispatcher(
      [handler],
      createPrisma({ delivered: new Set(['TestHandler']) }),
    );
    await dispatcher.dispatchPending();
    expect(handler.handle).not.toHaveBeenCalled();
  });

  it('ошибка обработчика → событие остаётся неопубликованным (повтор позже)', async () => {
    const handler = new TestHandler();
    handler.handle.mockRejectedValue(new Error('boom'));
    const { dispatcher, prisma, logger } = createDispatcher([handler]);
    await dispatcher.dispatchPending();
    expect(prisma.event.updateMany).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledOnce();
  });

  it('прогресс по обработчику: успешный сосед не перевызывается при падении другого', async () => {
    const ok = new TestHandler();
    const failing = new SecondHandler();
    failing.handle.mockRejectedValueOnce(new Error('boom'));
    const { dispatcher, prisma } = createDispatcher([ok, failing]);

    await dispatchTimes(dispatcher, 2);
    expect(ok.handle).toHaveBeenCalledTimes(1);
    expect(failing.handle).toHaveBeenCalledTimes(2);
    expect(prisma.event.updateMany).toHaveBeenCalledTimes(1);
  });

  it('упорно падающее событие уходит в бэкофф и исключается из выборки', async () => {
    const handler = new TestHandler();
    handler.handle.mockRejectedValue(new Error('poison'));
    const { dispatcher, prisma } = createDispatcher([handler]);

    await dispatchTimes(dispatcher, 3);
    expect(handler.handle).toHaveBeenCalledTimes(3);
    await dispatcher.dispatchPending();
    expect(prisma.event.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { publishedAt: null, id: { notIn: ['e1'] } } }),
    );
  });

  it('FK-ошибка доставки (строку события удалили конкурентно) — тихий скип', async () => {
    const prisma = createPrisma();
    prisma.eventDelivery.createMany.mockRejectedValue(
      Object.assign(new Error('Foreign key constraint violated'), { code: 'P2003' }),
    );
    const { dispatcher, logger } = createDispatcher([new TestHandler()], prisma);
    await dispatcher.dispatchPending();
    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalled();
  });

  it('конкурентный вызов ДОЖИДАЕТСЯ in-flight прохода и делает свой (не no-op)', async () => {
    const handler = new TestHandler();
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    handler.handle.mockImplementation(() => gate);
    let findManyCalls = 0;
    const prisma = createPrisma({ events: () => (++findManyCalls === 1 ? [EVENT] : []) });
    const { dispatcher } = createDispatcher([handler], prisma);

    const background = dispatcher.dispatchPending();
    await vi.waitFor(() => expect(handler.handle).toHaveBeenCalled());
    const foreground = dispatcher.dispatchPending();
    release();
    await Promise.all([background, foreground]);

    expect(findManyCalls).toBe(2);
    expect(prisma.event.updateMany).toHaveBeenCalledWith({
      where: { id: 'e1', publishedAt: null },
      data: { publishedAt: expect.any(Date) },
    });
  });

  it.each<[string, number]>([
    ['первым', 0],
    ['в середине', 1],
    ['последним', 2],
  ])('AUD-012: падающий обработчик %s не блокирует остальных', async (_position, failIndex) => {
    const handlers = [new TestHandler(), new SecondHandler(), new ThirdHandler()];
    handlers[failIndex]!.handle.mockRejectedValueOnce(new Error('boom'));
    const { dispatcher, prisma } = createDispatcher(handlers);

    await dispatcher.dispatchPending();
    expect(handlers.map((h) => h.handle.mock.calls.length)).toEqual([1, 1, 1]);
    expect(prisma.event.updateMany).not.toHaveBeenCalled();

    await dispatcher.dispatchPending();
    expect(handlers.map((h) => h.handle.mock.calls.length)).toEqual(
      handlers.map((_, i) => (i === failIndex ? 2 : 1)),
    );
    expect(prisma.event.updateMany).toHaveBeenCalledTimes(1);
  });

  it('retryForever: после > POISON_ATTEMPTS сбоев остаётся в повторах и доставляется после восстановления (#1108)', async () => {
    const handler = new RetryForeverHandler();
    handler.handle.mockRejectedValue(
      Object.assign(new Error('redis down'), { retryForever: true }),
    );
    const { dispatcher, prisma } = createDispatcher([handler]);

    await dispatchTimes(dispatcher, DISPATCHER_POISON_ATTEMPTS + 1);
    expect(handler.handle).toHaveBeenCalledTimes(DISPATCHER_POISON_ATTEMPTS + 1);
    expect(prisma.eventDelivery.createMany).not.toHaveBeenCalled();
    expect(prisma.event.updateMany).not.toHaveBeenCalled();

    // Восстановление зависимости: обработчик успешно отрабатывает, событие публикуется.
    handler.handle.mockResolvedValue(undefined);
    await dispatcher.dispatchPending();
    expect(handler.handle).toHaveBeenCalledTimes(DISPATCHER_POISON_ATTEMPTS + 2);
    expect(prisma.eventDelivery.createMany).toHaveBeenCalledWith({
      data: [{ eventId: 'e1', handler: 'RetryForeverHandler' }],
      skipDuplicates: true,
    });
    expect(prisma.event.updateMany).toHaveBeenCalledWith({
      where: { id: 'e1', publishedAt: null },
      data: { publishedAt: expect.any(Date) },
    });
  });

  it('AUD-012: после потолка попыток обработчик снимается с повторов, событие публикуется', async () => {
    const handler = new TestHandler();
    handler.handle.mockRejectedValue(new Error('poison'));
    const { dispatcher, prisma, logger } = createDispatcher([handler]);

    await dispatchTimes(dispatcher, DISPATCHER_POISON_ATTEMPTS);
    expect(handler.handle).toHaveBeenCalledTimes(DISPATCHER_POISON_ATTEMPTS);
    expect(prisma.eventDelivery.createMany).toHaveBeenCalledWith({
      data: [{ eventId: 'e1', handler: 'TestHandler' }],
      skipDuplicates: true,
    });
    expect(prisma.event.updateMany).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: 'e1', handler: 'TestHandler' }),
      expect.stringContaining('poison'),
    );

    await dispatcher.dispatchPending();
    expect(handler.handle).toHaveBeenCalledTimes(DISPATCHER_POISON_ATTEMPTS);
  });

  it.each<[string, () => { handle: ReturnType<typeof vi.fn> }]>([
    ['directory.user.deactivated', () => new DeactivatedHandler()],
    ['directory.role.access_changed', () => new RoleAccessHandler()],
    ['directory.user.updated', () => new UserUpdatedHandler()],
  ])('AUD-002: отзыв доступа %s не снимается с повторов после потолка', async (type, make) => {
    const handler = make();
    handler.handle.mockRejectedValue(new Error('redis down'));
    const events = [{ ...EVENT, id: 'e2', type }];
    const { dispatcher, prisma } = createDispatcher(
      [handler],
      createPrisma({ events: () => events }),
    );

    await dispatchTimes(dispatcher, DISPATCHER_POISON_ATTEMPTS);
    expect(handler.handle).toHaveBeenCalledTimes(DISPATCHER_POISON_ATTEMPTS);
    expect(prisma.eventDelivery.createMany).not.toHaveBeenCalled();
    expect(prisma.event.updateMany).not.toHaveBeenCalled();

    await dispatcher.dispatchPending();
    expect(handler.handle).toHaveBeenCalledTimes(DISPATCHER_POISON_ATTEMPTS + 1);
  });

  it('W1-02: доменная P2003 из handler.handle идёт в retry и poison-pill, не останавливая соседей', async () => {
    const failing = new TestHandler();
    failing.handle.mockRejectedValue(
      Object.assign(new Error('FK task missing'), { code: 'P2003' }),
    );
    const healthy = new SecondHandler();
    const { dispatcher, prisma, logger } = createDispatcher([failing, healthy]);

    await dispatchTimes(dispatcher, DISPATCHER_POISON_ATTEMPTS);
    expect(healthy.handle).toHaveBeenCalledTimes(1);
    expect(failing.handle).toHaveBeenCalledTimes(DISPATCHER_POISON_ATTEMPTS);
    expect(logger.error).toHaveBeenCalled();
    expect(prisma.event.updateMany).toHaveBeenCalledTimes(1);
  });

  it('W1-17: падение вторичного обработчика на USER_UPDATED уходит в poison-pill, не блокируя critical', async () => {
    const secondary = new SecondaryUserUpdatedHandler();
    secondary.handle.mockRejectedValue(new Error('search index bug'));
    const events = [{ ...EVENT, id: 'e3', type: DIRECTORY_EVENTS.USER_UPDATED }];
    const { dispatcher, prisma } = createDispatcher(
      [secondary],
      createPrisma({ events: () => events }),
    );

    await dispatchTimes(dispatcher, DISPATCHER_POISON_ATTEMPTS);
    expect(secondary.handle).toHaveBeenCalledTimes(DISPATCHER_POISON_ATTEMPTS);
    expect(prisma.event.updateMany).toHaveBeenCalledTimes(1);
  });
});
