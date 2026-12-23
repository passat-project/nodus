import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DIRECTORY_EVENTS, type DomainEvent } from '@nodus/contracts';

import { UserDeactivatedUrgentRepeatHandler } from './user-deactivated-urgent-repeat.handler.js';

const USER = '33333333-3333-3333-3333-333333333333';
const TX = 'tx-handle';

function event(payload: Record<string, unknown>): DomainEvent<{ userId?: string }> {
  return {
    id: 'evt-1',
    type: DIRECTORY_EVENTS.USER_DEACTIVATED,
    actorId: null,
    payload,
    createdAt: new Date().toISOString(),
  } as never;
}

describe('UserDeactivatedUrgentRepeatHandler (#1786)', () => {
  const repo = { stopUrgentRepeatsForUser: vi.fn() };
  const txRunner = { run: vi.fn((cb: (tx: string) => unknown) => cb(TX)) };
  const repeats = { cancelMany: vi.fn() };
  let handler: UserDeactivatedUrgentRepeatHandler;

  beforeEach(() => {
    vi.clearAllMocks();
    repo.stopUrgentRepeatsForUser.mockResolvedValue([]);
    handler = new UserDeactivatedUrgentRepeatHandler(
      repo as never,
      txRunner as never,
      repeats as never,
    );
  });

  it('в транзакции гасит открытые urgent-уведомления и снимает их задания повторов', async () => {
    repo.stopUrgentRepeatsForUser.mockResolvedValue(['n-1', 'n-2']);

    await handler.handle(event({ userId: USER }));

    expect(UserDeactivatedUrgentRepeatHandler.eventType).toBe(DIRECTORY_EVENTS.USER_DEACTIVATED);
    expect(repo.stopUrgentRepeatsForUser).toHaveBeenCalledWith(USER, TX);
    expect(repeats.cancelMany).toHaveBeenCalledWith(['n-1', 'n-2']);
  });

  it('если открытых уведомлений нет — очередь не трогает', async () => {
    await handler.handle(event({ userId: USER }));
    expect(repo.stopUrgentRepeatsForUser).toHaveBeenCalledWith(USER, TX);
    expect(repeats.cancelMany).not.toHaveBeenCalled();
  });

  it('без userId — no-op', async () => {
    await handler.handle(event({}));
    await handler.handle(event({ userId: '' }));
    expect(repo.stopUrgentRepeatsForUser).not.toHaveBeenCalled();
    expect(repeats.cancelMany).not.toHaveBeenCalled();
  });
});
