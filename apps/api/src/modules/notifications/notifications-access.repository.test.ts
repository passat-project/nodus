import { describe, expect, it, vi } from 'vitest';
import { NOTIFICATION_EVENTS } from '@nodus/contracts';

import { NotificationsAccessRepository } from './notifications-access.repository.js';
import { NotificationsService } from './notifications.service.js';
import { WebPushRepository } from './web-push.repository.js';
import { WebPushService } from './web-push.service.js';

describe('NotificationsAccessRepository, пакетная очистка и WebPush sessionId (W14-03/04/05)', () => {
  it('NotificationsAccessRepository: findUserIdsBySource, findUserIdsBySources, findSourceIdsByUsers, delete*', async () => {
    const queryRaw = vi
      .fn()
      // findUserIdsBySource
      .mockResolvedValueOnce([{ user_id: 'u-1' }, { user_id: 'u-2' }])
      // findUserIdsBySources
      .mockResolvedValueOnce([
        { source_id: 's-1', user_id: 'u-1' },
        { source_id: 's-1', user_id: 'u-2' },
        { source_id: 's-2', user_id: 'u-3' },
      ])
      // findSourceIdsByUsers
      .mockResolvedValueOnce([
        { user_id: 'u-1', source_id: 'l-1' },
        { user_id: 'u-1', source_id: 'l-2' },
      ])
      // deleteBySourcesForUsers
      .mockResolvedValueOnce([{ user_id: 'u-1' }, { user_id: 'u-1' }, { user_id: 'u-2' }]);
    const executeRaw = vi.fn().mockResolvedValue(2);

    const repo = new NotificationsAccessRepository({
      $queryRaw: queryRaw,
      $executeRaw: executeRaw,
    } as never);

    expect(await repo.findUserIdsBySource('letter', 'l-1')).toEqual(['u-1', 'u-2']);

    const bySource = await repo.findUserIdsBySources('task', ['s-1', 's-2']);
    expect(bySource.get('s-1')).toEqual(['u-1', 'u-2']);
    expect(bySource.get('s-2')).toEqual(['u-3']);
    expect((await repo.findUserIdsBySources('task', [])).size).toBe(0);

    expect(await repo.findSourceIdsByUsers('letter', ['u-1'])).toEqual([
      { userId: 'u-1', sourceId: 'l-1' },
      { userId: 'u-1', sourceId: 'l-2' },
    ]);
    expect(await repo.findSourceIdsByUsers('letter', [])).toEqual([]);

    expect(await repo.deleteBySourcesForUsers('task', ['s-1'], ['u-1', 'u-2'])).toEqual([
      'u-1',
      'u-2',
    ]);
    expect(await repo.deleteBySourcesForUsers('task', [], ['u-1'])).toEqual([]);

    expect(await repo.deleteByUserAndSources('letter', 'u-1', ['l-1', 'l-2'])).toBe(true);
    expect(await repo.deleteByUserAndSources('letter', 'u-1', [])).toBe(false);
  });

  it('NotificationsService: purgeBySourcesForUsers и purgeByUserSources эмитят по 1 notification.read на пользователя', async () => {
    const fakeTx = {};
    const txRunner = { run: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(fakeTx)) };
    const eventBus = { emit: vi.fn().mockResolvedValue(undefined) };
    const accessRepo = {
      deleteBySourcesForUsers: vi.fn().mockResolvedValue(['u-1', 'u-2']),
      deleteByUserAndSources: vi.fn().mockResolvedValue(true),
    };
    const service = new NotificationsService(
      {} as never,
      txRunner as never,
      eventBus as never,
      {} as never,
      {} as never,
      accessRepo as never,
    );

    expect(await service.purgeBySourcesForUsers('task', ['t-1', 't-2'], ['u-1', 'u-2'])).toBe(2);
    expect(eventBus.emit).toHaveBeenCalledTimes(2);
    expect(eventBus.emit).toHaveBeenCalledWith(
      fakeTx,
      NOTIFICATION_EVENTS.READ,
      expect.objectContaining({ userId: 'u-1', sourceId: null, sourceType: 'task' }),
      expect.any(Object),
    );

    eventBus.emit.mockClear();
    expect(await service.purgeByUserSources('letter', 'u-1', ['l-1', 'l-2'])).toBe(true);
    expect(eventBus.emit).toHaveBeenCalledTimes(1);
    expect(eventBus.emit).toHaveBeenCalledWith(
      fakeTx,
      NOTIFICATION_EVENTS.READ,
      expect.objectContaining({ userId: 'u-1', sourceId: null, sourceType: 'letter' }),
      expect.any(Object),
    );

    // Пустые входы и fallback без accessRepo
    expect(await service.purgeBySourcesForUsers('task', [], ['u-1'])).toBe(0);
    expect(await service.purgeByUserSources('letter', 'u-1', [])).toBe(false);
  });

  it('WebPushRepository и WebPushService: привязка sessionId и адресный отзыв сессий', async () => {
    const deleteMany = vi.fn().mockResolvedValue({ count: 1 });
    const pushRepo = new WebPushRepository({ pushSubscription: { deleteMany } } as never);

    expect(await pushRepo.deleteBySessionId('u-1', '11111111-1111-4111-8111-111111111111')).toBe(1);
    expect(deleteMany).toHaveBeenCalledWith({
      where: { userId: 'u-1', sessionId: '11111111-1111-4111-8111-111111111111' },
    });

    expect(
      await pushRepo.deleteBySessionIds('u-1', ['22222222-2222-4222-8222-222222222222'], true),
    ).toBe(1);
    expect(deleteMany).toHaveBeenLastCalledWith({
      where: {
        userId: 'u-1',
        OR: [{ sessionId: { in: ['22222222-2222-4222-8222-222222222222'] } }, { sessionId: null }],
      },
    });
    expect(await pushRepo.deleteBySessionIds('u-1', [], false)).toBe(0);

    const mockPushRepo = {
      deleteBySessionId: vi.fn().mockResolvedValue(1),
      deleteBySessionIds: vi.fn().mockResolvedValue(2),
    };
    const webPushService = new WebPushService(mockPushRepo as never, {} as never, {} as never);

    expect(
      await webPushService.revokeForSession('u-1', '11111111-1111-4111-8111-111111111111'),
    ).toBe(1);
    expect(await webPushService.revokeForSession('u-1', 'not-a-uuid')).toBe(0);
    expect(
      await webPushService.revokeForSessions(
        'u-1',
        ['22222222-2222-4222-8222-222222222222', 'bad'],
        true,
      ),
    ).toBe(2);
    expect(mockPushRepo.deleteBySessionIds).toHaveBeenCalledWith(
      'u-1',
      ['22222222-2222-4222-8222-222222222222'],
      true,
    );
  });
});
