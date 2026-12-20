import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import type { Redis } from 'ioredis';

import { getOrLoadOrgRoleCache } from '../../../core/ports/org-role-cache.js';
import {
  ORG_ROLE_CACHE_INVALIDATE_CHANNEL,
  OrgRoleCacheInvalidatorHandler,
} from './org-role-cache-invalidator.handler.js';

/** Создаёт пару мок-клиентов Redis (publisher + subscriber) для проверки Pub/Sub инвалидации. */
function makeRedisMock(status = 'ready') {
  const sub = Object.assign(new EventEmitter(), {
    status,
    subscribe: vi.fn(async () => 1),
    disconnect: vi.fn(),
  });
  const pub = {
    status,
    publish: vi.fn(async () => 1),
    duplicate: vi.fn(() => sub),
  };
  return { pub: pub as unknown as Redis, sub, pubMock: pub };
}

describe('OrgRoleCacheInvalidatorHandler (W17-28, Redis Pub/Sub)', () => {
  it('рассылает сигнал инвалидации через fail-fast runRedisCommand, сбрасывает кэш при reconnect ready и отписывается при destroy', async () => {
    const { pub, sub, pubMock } = makeRedisMock('ready');
    const handler = new OrgRoleCacheInvalidatorHandler(pub);
    handler.onModuleInit();

    expect(pubMock.duplicate).toHaveBeenCalledWith({ connectionName: 'api:org-role-cache-sub' });
    expect(sub.subscribe).toHaveBeenCalledWith(ORG_ROLE_CACHE_INVALIDATE_CHANNEL);

    // 1. Локальное событие сбрасывает локальный кэш и публикует сигнал в Redis.
    const prisma = {};
    const loader = vi.fn(async () => ['v1']);
    await getOrLoadOrgRoleCache(prisma, 'k', loader);
    expect(loader).toHaveBeenCalledTimes(1);

    await handler.handle();
    expect(pubMock.publish).toHaveBeenCalledWith(
      ORG_ROLE_CACHE_INVALIDATE_CHANNEL,
      expect.any(String),
    );
    await getOrLoadOrgRoleCache(prisma, 'k', loader);
    expect(loader).toHaveBeenCalledTimes(2);

    // 2. Сигнал от другой реплики (чужой instanceId) сбрасывает локальный кэш.
    sub.emit('message', ORG_ROLE_CACHE_INVALIDATE_CHANNEL, 'other-replica-id');
    await getOrLoadOrgRoleCache(prisma, 'k', loader);
    expect(loader).toHaveBeenCalledTimes(3);

    // 3. Повторное событие ready (после обрыва и переподключения Redis) сбрасывает локальный кэш.
    sub.emit('ready');
    await getOrLoadOrgRoleCache(prisma, 'k', loader);
    expect(loader).toHaveBeenCalledTimes(4);

    // 4. При недоступном Redis handle() не зависает и не бросает ошибку.
    pubMock.status = 'reconnecting';
    await expect(handler.handle()).resolves.toBeUndefined();
    expect(pubMock.publish).toHaveBeenCalledTimes(1);

    // 5. Корректная отписка при shutdown.
    handler.onModuleDestroy();
    expect(sub.disconnect).toHaveBeenCalledTimes(1);
    expect(sub.listenerCount('message')).toBe(0);
    expect(sub.listenerCount('ready')).toBe(0);
  });

  it('не падает при ошибке подписки и ошибке инициализации duplicateRedisClient', async () => {
    const { pub, sub } = makeRedisMock('ready');
    sub.subscribe.mockRejectedValueOnce(new Error('sub failed'));
    const h1 = new OrgRoleCacheInvalidatorHandler(pub);
    expect(() => h1.onModuleInit()).not.toThrow();
    await Promise.resolve();
    h1.onModuleDestroy();

    const brokenPub = {
      status: 'ready',
      publish: vi.fn(async () => 1),
      duplicate: vi.fn(() => {
        throw new Error('duplicate failed');
      }),
    } as unknown as Redis;
    const h2 = new OrgRoleCacheInvalidatorHandler(brokenPub);
    expect(() => h2.onModuleInit()).not.toThrow();
    h2.onModuleDestroy();
  });
});
