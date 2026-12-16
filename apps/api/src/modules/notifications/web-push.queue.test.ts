import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  computeWebPushDelayMs,
  WEB_PUSH_BASE_DELAY_MS,
  WEB_PUSH_ONLINE_DELAY_MS,
  WebPushQueue,
} from './web-push.queue.js';

describe('WebPushQueue (#1283 / #1439 / #1624)', () => {
  const originalEnabled = process.env.WEB_PUSH_ENABLED;

  afterEach(() => {
    if (originalEnabled === undefined) delete process.env.WEB_PUSH_ENABLED;
    else process.env.WEB_PUSH_ENABLED = originalEnabled;
  });

  it('возвращает isConfigured() === false и работает как no-op при выключенном WEB_PUSH_ENABLED', async () => {
    process.env.WEB_PUSH_ENABLED = 'false';
    const logger = { setContext: vi.fn(), warn: vi.fn() };
    const queue = new WebPushQueue(logger as never);

    expect(queue.isConfigured()).toBe(false);
    await expect(queue.enqueue('n-1', 0)).resolves.toBeUndefined();
    await expect(queue.enqueueBatch(['n-1', 'n-2'], 0)).resolves.toBeUndefined();
    await queue.onModuleDestroy();
  });

  it('computeWebPushDelayMs соблюдает матрицу задержек по приоритету, online и isChat (#1624)', () => {
    // Urgent: 3 с при активном ПК, 0 с в фоне (независимо от isChat).
    expect(
      computeWebPushDelayMs({ notificationId: 'n1', priority: 'urgent', isChat: true }, true),
    ).toBe(WEB_PUSH_BASE_DELAY_MS);
    expect(
      computeWebPushDelayMs({ notificationId: 'n1', priority: 'urgent', isChat: false }, true),
    ).toBe(WEB_PUSH_BASE_DELAY_MS);
    expect(
      computeWebPushDelayMs({ notificationId: 'n1', priority: 'urgent', isChat: true }, false),
    ).toBe(0);

    // Не-urgent при активном ПК: 30 с (и чат, и задачи/письма).
    expect(
      computeWebPushDelayMs({ notificationId: 'n2', priority: 'high', isChat: true }, true),
    ).toBe(WEB_PUSH_ONLINE_DELAY_MS);
    expect(
      computeWebPushDelayMs({ notificationId: 'n2', priority: 'medium', isChat: false }, true),
    ).toBe(WEB_PUSH_ONLINE_DELAY_MS);

    // Не-urgent в фоне: 3 с для чатов, 0 с для не-чатовых и при undefined isChat.
    expect(
      computeWebPushDelayMs({ notificationId: 'n3', priority: 'high', isChat: true }, false),
    ).toBe(WEB_PUSH_BASE_DELAY_MS);
    expect(
      computeWebPushDelayMs({ notificationId: 'n3', priority: 'medium', isChat: false }, false),
    ).toBe(0);
    expect(computeWebPushDelayMs({ notificationId: 'n3', priority: 'high' }, false)).toBe(0);
  });

  it('enqueue и enqueueBatch делают один MGET в Redis и задают индивидуальный delay (fail-open при ошибке)', async () => {
    process.env.WEB_PUSH_ENABLED = 'false';
    const logger = { setContext: vi.fn(), warn: vi.fn() };
    const mget = vi.fn().mockResolvedValue(['1', null]);
    const sharedRedis = { status: 'ready', mget };
    const wq = new WebPushQueue(logger as never, sharedRedis as never);
    const add = vi.fn().mockResolvedValue(undefined);
    const addBulk = vi.fn().mockResolvedValue(undefined);
    (wq as unknown as { queue: { add: typeof add; addBulk: typeof addBulk } }).queue = {
      add,
      addBulk,
    };

    // Одиночный enqueue: user-1 online → delay 30 000 мс.
    mget.mockResolvedValueOnce(['1']);
    await wq.enqueue({ notificationId: 'n-1', userId: 'u-1', priority: 'high', isChat: true }, 0);
    expect(mget).toHaveBeenCalledWith('nodus:presence:online:u-1');
    expect(add).toHaveBeenCalledWith(
      'deliver',
      { notificationId: 'n-1', attempt: 0 },
      expect.objectContaining({ jobId: 'wpush-n-1-0', delay: WEB_PUSH_ONLINE_DELAY_MS }),
    );

    // Пакетный enqueueBatch: u-1 online (30 с), u-2 offline + чат (3 с), u-3 без userId (0 с).
    mget.mockResolvedValueOnce(['1', null]);
    await wq.enqueueBatch(
      [
        { notificationId: 'n-a', userId: 'u-1', priority: 'medium', isChat: true },
        { notificationId: 'n-b', userId: 'u-2', priority: 'high', isChat: true },
        'n-c',
      ],
      0,
    );
    expect(mget).toHaveBeenLastCalledWith('nodus:presence:online:u-1', 'nodus:presence:online:u-2');
    const bulkArg = addBulk.mock.calls[0]?.[0] as Array<{
      data: { notificationId: string };
      opts: { delay?: number };
    }>;
    expect(bulkArg).toHaveLength(3);
    expect(bulkArg[0]?.opts.delay).toBe(WEB_PUSH_ONLINE_DELAY_MS);
    expect(bulkArg[1]?.opts.delay).toBe(WEB_PUSH_BASE_DELAY_MS);
    expect(bulkArg[2]?.opts.delay).toBeUndefined();

    // Fail-open при ошибке MGET: джоба всё равно ставится как offline.
    mget.mockRejectedValueOnce(new Error('redis down'));
    await wq.enqueue(
      { notificationId: 'n-err', userId: 'u-1', priority: 'urgent', isChat: true },
      0,
    );
    expect(add).toHaveBeenLastCalledWith(
      'deliver',
      { notificationId: 'n-err', attempt: 0 },
      expect.not.objectContaining({ delay: expect.any(Number) }),
    );

    // Fail-open при не-ready Redis: MGET не вызывается.
    sharedRedis.status = 'reconnecting';
    mget.mockClear();
    await wq.enqueue(
      { notificationId: 'n-cold', userId: 'u-1', priority: 'high', isChat: true },
      0,
    );
    expect(mget).not.toHaveBeenCalled();
  });
});
