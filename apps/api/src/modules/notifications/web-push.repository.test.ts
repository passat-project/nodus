import { beforeEach, describe, expect, it, vi } from 'vitest';

import { WebPushRepository } from './web-push.repository.js';

describe('WebPushRepository', () => {
  const pushSubscription = {
    upsert: vi.fn(),
    findMany: vi.fn(),
    deleteMany: vi.fn(),
  };
  const prisma = {
    pushSubscription,
    $transaction: vi.fn(
      async (cb: (tx: { pushSubscription: typeof pushSubscription }) => unknown) =>
        cb({ pushSubscription }),
    ),
  };

  let repo: WebPushRepository;

  beforeEach(() => {
    vi.clearAllMocks();
    repo = new WebPushRepository(prisma as never);
  });

  it('выполняет upsert и подрезку сверх лимита в одной транзакции', async () => {
    const record = {
      id: 'sub-1',
      userId: 'u-1',
      endpoint: 'https://fcm.googleapis.com/fcm/send/1',
      p256dh: 'p256',
      auth: 'auth',
      userAgent: 'Android',
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    pushSubscription.upsert.mockResolvedValue(record);
    pushSubscription.findMany.mockResolvedValue([{ id: 'old-21' }]);
    pushSubscription.deleteMany.mockResolvedValue({ count: 1 });

    const saved = await repo.upsert('u-1', {
      endpoint: record.endpoint,
      p256dh: 'p256',
      auth: 'auth',
      userAgent: 'Android',
    });

    expect(saved).toEqual(record);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(pushSubscription.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['old-21'] } },
    });
  });

  it('удаляет подписку по endpoint, по id строго у владельца и отзывает все подписки пользователя', async () => {
    pushSubscription.deleteMany.mockResolvedValueOnce({ count: 1 });
    expect(await repo.deleteByEndpoint('u-1', 'https://fcm.googleapis.com/a')).toBe(1);
    expect(pushSubscription.deleteMany).toHaveBeenLastCalledWith({
      where: { userId: 'u-1', endpoint: 'https://fcm.googleapis.com/a' },
    });

    pushSubscription.deleteMany.mockResolvedValueOnce({ count: 1 });
    expect(await repo.deleteById('u-1', 'sub-1')).toBe(1);
    expect(pushSubscription.deleteMany).toHaveBeenLastCalledWith({
      where: { id: 'sub-1', userId: 'u-1' },
    });

    pushSubscription.deleteMany.mockResolvedValueOnce({ count: 3 });
    expect(await repo.deleteAllByUserId('u-1')).toBe(3);
    expect(pushSubscription.deleteMany).toHaveBeenLastCalledWith({
      where: { userId: 'u-1' },
    });
  });

  it('findSubscribedUserIds дедуплицирует userIds и не ходит в БД при пустом входе (#1439)', async () => {
    expect(await repo.findSubscribedUserIds([])).toEqual(new Set());
    expect(pushSubscription.findMany).not.toHaveBeenCalled();

    pushSubscription.findMany.mockResolvedValueOnce([{ userId: 'u-2' }]);
    const res = await repo.findSubscribedUserIds(['u-1', 'u-2', 'u-1', 'u-3']);
    expect(res).toEqual(new Set(['u-2']));
    expect(pushSubscription.findMany).toHaveBeenCalledWith({
      where: { userId: { in: ['u-1', 'u-2', 'u-3'] } },
      select: { userId: true },
      distinct: ['userId'],
    });
  });
});
