import { beforeEach, describe, expect, it, vi } from 'vitest';

import { WebPushRepository } from './web-push.repository.js';

describe('WebPushRepository (#1283)', () => {
  const prisma = {
    pushSubscription: {
      upsert: vi.fn(),
      findMany: vi.fn(),
      deleteMany: vi.fn(),
    },
  };
  let repo: WebPushRepository;

  beforeEach(() => {
    vi.clearAllMocks();
    repo = new WebPushRepository(prisma as never);
  });

  it('сохраняет подписку через upsert по endpoint и подрезает хвост сверх лимита', async () => {
    const saved = {
      id: 'sub-1',
      userId: 'u1',
      endpoint: 'https://fcm.googleapis.com/fcm/send/1',
      p256dh: 'p256dh-key',
      auth: 'auth-key',
      userAgent: 'Android · Chrome',
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    prisma.pushSubscription.upsert.mockResolvedValue(saved);
    prisma.pushSubscription.findMany.mockResolvedValue([{ id: 'old-21' }]);
    prisma.pushSubscription.deleteMany.mockResolvedValue({ count: 1 });

    const result = await repo.upsert('u1', {
      endpoint: saved.endpoint,
      p256dh: saved.p256dh,
      auth: saved.auth,
      userAgent: saved.userAgent,
    });

    expect(result).toEqual(saved);
    expect(prisma.pushSubscription.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['old-21'] } },
    });
  });

  it('удаляет подписку только для указанного userId (IDOR-защита) и чистит мёртвые id', async () => {
    prisma.pushSubscription.deleteMany.mockResolvedValue({ count: 1 });
    expect(await repo.deleteByEndpoint('u1', 'https://fcm.googleapis.com/1')).toBe(1);
    expect(prisma.pushSubscription.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'u1', endpoint: 'https://fcm.googleapis.com/1' },
    });

    expect(await repo.deleteByIds([])).toBe(0);
    expect(await repo.deleteByIds(['s1', 's2'])).toBe(1);
  });
});
