import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import type { Redis } from 'ioredis';

import { getOrLoadOrgRoleCache } from '../../../core/ports/org-role-cache.js';
import {
  ORG_ROLE_CACHE_INVALIDATE_CHANNEL,
  OrgRoleCacheInvalidatorHandler,
} from './org-role-cache-invalidator.handler.js';

/** Создаёт пару мок-клиентов Redis (publisher + subscriber) для проверки Pub/Sub инвалидации. */
function makeRedisMock() {
  const sub = Object.assign(new EventEmitter(), {
    subscribe: vi.fn(async () => 1),
    disconnect: vi.fn(),
  });
  const pub = {
    publish: vi.fn(async () => 1),
    duplicate: vi.fn(() => sub),
  };
  return { pub: pub as unknown as Redis, sub, pubMock: pub };
}

describe('OrgRoleCacheInvalidatorHandler (W17-28, Redis Pub/Sub)', () => {
  it('рассылает сигнал инвалидации в Redis Pub/Sub, принимает сигнал другой реплики и отписывается при destroy', async () => {
    const { pub, sub, pubMock } = makeRedisMock();
    const handler = new OrgRoleCacheInvalidatorHandler(pub);
    await handler.onModuleInit();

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

    // 3. Корректная отписка при shutdown.
    handler.onModuleDestroy();
    expect(sub.disconnect).toHaveBeenCalledTimes(1);
    expect(sub.listenerCount('message')).toBe(0);
  });
});
