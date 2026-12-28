import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Redis } from 'ioredis';
import { DOMAIN_EVENTS_STREAM, type RealtimeEnvelope } from '@nodus/contracts';

import { RedisStreamPublisher } from './redis-stream-publisher.js';

/** Фейковый pipeline ioredis: собирает xadd-ы, exec управляем из теста. */
function fakeRedis() {
  const xadd = vi.fn();
  const pipeline = {
    xadd,
    exec: vi.fn(
      async () =>
        Array.from({ length: xadd.mock.calls.length || 1 }, (_, i) => [null, `1-${i + 1}`]) as [
          Error | null,
          unknown,
        ][],
    ),
  };
  return {
    status: 'ready',
    multi: vi.fn(() => pipeline),
    pipeline,
    xadd,
  };
}

function makePublisher(redis: ReturnType<typeof fakeRedis>) {
  const queryRaw = vi.fn();
  const executeRaw = vi.fn(async () => 0);
  const logger = { setContext: vi.fn(), info: vi.fn(), error: vi.fn() };
  const publisher = new RedisStreamPublisher(
    { $queryRaw: queryRaw, $executeRaw: executeRaw } as never,
    redis as unknown as Redis,
    logger as never,
  );
  return { publisher, queryRaw, executeRaw, logger };
}

describe('RedisStreamPublisher', () => {
  let redis: ReturnType<typeof fakeRedis>;
  let queryRaw: ReturnType<typeof makePublisher>['queryRaw'];
  let executeRaw: ReturnType<typeof makePublisher>['executeRaw'];
  let publisher: RedisStreamPublisher;

  beforeEach(async () => {
    vi.clearAllMocks();
    redis = fakeRedis();
    ({ publisher, queryRaw, executeRaw } = makePublisher(redis));
    await publisher.onModuleInit();
    await publisher.onModuleDestroy();
  });

  it('bootstrap помечает историю опубликованной — в стрим льётся только хвост', async () => {
    expect(executeRaw).toHaveBeenCalledTimes(1);
    // Публикация: хвост пуст — XADD нет.
    queryRaw.mockResolvedValueOnce([]);
    await publisher.publishPending();
    expect(redis.multi).not.toHaveBeenCalled();
  });

  it('публикует батч envelope-ами по seq и ставит метку fanout_at после XADD', async () => {
    const createdAt = new Date('2026-09-25T00:00:00.000Z');
    const actorId = '00000000-0000-4000-8000-0000000000a1';
    queryRaw.mockResolvedValueOnce([
      {
        id: 'e1',
        seq: 8n,
        type: 'chat.message_sent',
        payload: { messageId: 'm1' },
        createdAt,
        actorId,
      },
      // Системное событие: автора нет — поля actorId в envelope нет.
      {
        id: 'e2',
        seq: 9n,
        type: 'task.overdue',
        payload: { upToSeq: 3 },
        createdAt,
        actorId: null,
      },
    ]);
    await publisher.publishPending();

    expect(redis.xadd).toHaveBeenCalledTimes(2);
    expect(redis.xadd).toHaveBeenNthCalledWith(
      1,
      DOMAIN_EVENTS_STREAM,
      'MAXLEN',
      '~',
      10_000,
      '*',
      'envelope',
      JSON.stringify({
        type: 'chat.message_sent',
        payload: { messageId: 'm1' },
        seq: 8,
        ts: createdAt.toISOString(),
        actorId,
      } satisfies RealtimeEnvelope),
    );
    // Автор действия доходит до клиента (#1051): своего эха от чужой правки
    // клиент отличает по нему.
    expect(JSON.parse(redis.xadd.mock.calls[1]![6] as string)).not.toHaveProperty('actorId');
    // Bootstrap + метка батча.
    expect(executeRaw).toHaveBeenCalledTimes(2);
  });

  it('переносит originTabId из колонки events.origin_tab_id в RealtimeEnvelope без изменения payload (#1967)', async () => {
    const createdAt = new Date('2026-12-28T10:00:00.000Z');
    const actorId = '00000000-0000-4000-8000-0000000000a1';
    queryRaw.mockResolvedValueOnce([
      {
        id: 'e-tab',
        seq: 15n,
        type: 'task.updated',
        payload: { taskId: 't-1', fields: ['title'] },
        createdAt,
        actorId,
        originTabId: 'tab-browser-1234',
      },
      {
        id: 'e-no-tab',
        seq: 16n,
        type: 'task.updated',
        payload: { taskId: 't-2', fields: ['title'] },
        createdAt,
        actorId,
        originTabId: null,
      },
    ]);
    await publisher.publishPending();

    const withTab = JSON.parse(redis.xadd.mock.calls[0]![6] as string) as RealtimeEnvelope;
    expect(withTab.originTabId).toBe('tab-browser-1234');
    expect(withTab.payload).toEqual({ taskId: 't-1', fields: ['title'] });

    const withoutTab = JSON.parse(redis.xadd.mock.calls[1]![6] as string) as RealtimeEnvelope;
    expect(withoutTab).not.toHaveProperty('originTabId');
  });

  it('ошибка Redis не ставит метку — батч повторится целиком', async () => {
    redis.pipeline.exec.mockResolvedValueOnce([[new Error('boom'), null]] as [
      Error | null,
      unknown,
    ][]);
    queryRaw.mockResolvedValueOnce([
      { id: 'e1', seq: 8n, type: 'chat.message_sent', payload: {}, createdAt: new Date() },
    ]);
    await publisher.publishPending();

    // Только bootstrap-метка: батч не помечен и повторится следующим тиком.
    expect(executeRaw).toHaveBeenCalledTimes(1);
  });

  it('pipeline.exec() === null или неполный массив НЕ ставит fanout_at (W1-18)', async () => {
    redis.pipeline.exec.mockResolvedValueOnce(null as never);
    queryRaw.mockResolvedValueOnce([
      { id: 'e1', seq: 8n, type: 'chat.message_sent', payload: {}, createdAt: new Date() },
    ]);
    await publisher.publishPending();
    expect(executeRaw).toHaveBeenCalledTimes(1);
  });

  it('при redis.status !== ready публикация пропускается без обращения к БД (W1-18)', async () => {
    redis.status = 'reconnecting';
    await publisher.publishPending();
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it('W1-07: откладывает ревокацию до доставки критичного обработчика и будит диспетчер через wakeUp', async () => {
    const wakeUp = vi.fn();
    const dispatcher = {
      getCriticalHandlers: vi.fn((type: string) =>
        type === 'directory.role.access_changed' ? ['RoleAccessChangedHandler'] : [],
      ),
      wakeUp,
      dispatchPending: vi.fn(async () => undefined),
    };
    const eventDeliveryFindMany = vi.fn<() => Promise<{ eventId: string; handler: string }[]>>(
      async () => [],
    );
    const qRaw = vi.fn();
    const eRaw = vi.fn(async () => 0);
    const pub = new RedisStreamPublisher(
      {
        $queryRaw: qRaw,
        $executeRaw: eRaw,
        eventDelivery: { findMany: eventDeliveryFindMany },
      } as never,
      redis as unknown as Redis,
      { setContext: vi.fn(), info: vi.fn(), error: vi.fn() } as never,
      dispatcher as never,
    );

    qRaw.mockResolvedValueOnce([
      {
        id: 'rev-1',
        seq: 1n,
        type: 'directory.role.access_changed',
        payload: { userIds: ['u1'] },
        createdAt: new Date(),
        actorId: null,
        publishedAt: null,
      },
    ]);
    await pub.publishPending();
    expect(wakeUp).toHaveBeenCalledWith(['rev-1']);
    expect(redis.xadd).not.toHaveBeenCalled();
    expect(eRaw).not.toHaveBeenCalled();

    // После доставки критичного обработчика событие публикуется в Redis Stream.
    eventDeliveryFindMany.mockResolvedValueOnce([
      { eventId: 'rev-1', handler: 'RoleAccessChangedHandler' },
    ]);
    qRaw.mockResolvedValueOnce([
      {
        id: 'rev-1',
        seq: 1n,
        type: 'directory.role.access_changed',
        payload: { userIds: ['u1'] },
        createdAt: new Date(),
        actorId: null,
        publishedAt: null,
      },
    ]);
    await pub.publishPending();
    expect(redis.xadd).toHaveBeenCalledTimes(1);
    expect(eRaw).toHaveBeenCalledTimes(1);
  });
  it('параллельный вызов ждёт чужой проход и делает СВОЙ — не пустой no-op (#358)', async () => {
    let releaseFirst!: (rows: unknown[]) => void;
    queryRaw.mockImplementationOnce(
      () => new Promise((resolve) => (releaseFirst = resolve as (rows: unknown[]) => void)),
    );
    const createdAt = new Date();
    queryRaw.mockResolvedValueOnce([
      { id: 'late', seq: 10n, type: 'notification.dispatch_requested', payload: {}, createdAt },
    ]);
    const background = publisher.publishPending(); // фоновый тик: SELECT ещё до свежего события
    const manual = publisher.publishPending(); // ручной прогон теста
    releaseFirst([]);
    await Promise.all([background, manual]);

    expect(queryRaw).toHaveBeenCalledTimes(2);
    expect(redis.xadd).toHaveBeenCalledTimes(1);
  });
  it('фоновый тик при живом проходе — пропуск, не очередь (зависший Redis не копит тики)', async () => {
    vi.useFakeTimers();
    try {
      await publisher.onModuleInit();
      queryRaw.mockClear();
      queryRaw.mockImplementationOnce(() => new Promise(() => undefined)); // проход завис
      void publisher.publishPending();
      await vi.advanceTimersByTimeAsync(1_000); // 20 тиков по 50 мс
      expect(queryRaw).toHaveBeenCalledTimes(1);
    } finally {
      void publisher.onModuleDestroy();
      vi.useRealTimers();
    }
  });
});
