import { describe, expect, it, vi } from 'vitest';
import { DIRECTORY_EVENTS } from '@nodus/contracts';

import { UserDeactivatedPressHandler } from './user-deactivated-press.handler.js';

/** Unit-тесты DATA-07: lockForPress до чтения раунда и отмена раунда при 0 оставшихся участников. */
describe('UserDeactivatedPressHandler (DATA-07)', () => {
  it('сначала берёт lockForPress, затем читает раунд и отменяет сбор при 0 оставшихся (вместо 0/0 кворума)', async () => {
    const order: string[] = [];
    const round = {
      id: 'round-1',
      entityKind: 'task',
      entityId: 'task-1',
      transitionId: 'tr-1',
      stageId: 'st-1',
      completedAt: null,
      cancelledAt: null,
      config: {
        quorum: { kind: 'all' },
        order: 'parallel',
        sources: [{ kind: 'role', roles: ['assignee'] }],
      },
      entries: [{ id: 'e-1', userId: 'u-last', state: 'waiting' }],
    };
    const repo = {
      findOpenRoundsForUser: vi.fn(async () => [
        { id: 'round-1', entityKind: 'task', entityId: 'task-1' },
      ]),
      findRoundById: vi.fn(async () => {
        order.push('findRound');
        return round;
      }),
      updateEntry: vi.fn(async () => undefined),
      completeRound: vi.fn(async () => undefined),
      cancelRound: vi.fn(async () => undefined),
    };
    const completionBlocked = vi.fn(async () => undefined);
    const hosts = {
      get: vi.fn(() => ({
        lockForPress: vi.fn(async () => {
          order.push('lock');
          return { id: 'task-1' };
        }),
        reasons: { deactivated: 'Сотрудник деактивирован', quorumAfterRemoval: 'Кворум собран' },
        events: { completionBlocked },
      })),
    };
    const handler = new UserDeactivatedPressHandler(
      { run: vi.fn((fn: (tx: unknown) => Promise<unknown>) => fn({})) } as never,
      repo as never,
      hosts as never,
      { write: vi.fn(async () => undefined) } as never,
    );

    await handler.handle({
      id: 'ev-1',
      type: DIRECTORY_EVENTS.USER_DEACTIVATED,
      actorId: 'admin',
      createdAt: new Date().toISOString(),
      payload: { userId: 'u-last' },
    });

    expect(order).toEqual(['lock', 'findRound']);
    expect(repo.cancelRound).toHaveBeenCalledTimes(1);
    expect(repo.completeRound).not.toHaveBeenCalled();
    expect(completionBlocked).toHaveBeenCalledTimes(1);
  });
});
