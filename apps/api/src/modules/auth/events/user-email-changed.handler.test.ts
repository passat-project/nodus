import { describe, expect, it, vi } from 'vitest';
import { DIRECTORY_EVENTS, type DomainEvent, type UserEmailChangedPayload } from '@nodus/contracts';

import { UserEmailChangedHandler } from './user-email-changed.handler.js';

/** Собирает доменное событие `directory.user.email_changed` для unit-тестов (#2043). */
function makeEvent(
  payload: Partial<UserEmailChangedPayload>,
  createdAt = '2026-12-30T12:00:00.000Z',
): DomainEvent<UserEmailChangedPayload> {
  return {
    id: 'evt-1',
    type: DIRECTORY_EVENTS.USER_EMAIL_CHANGED,
    aggregateType: 'user',
    aggregateId: payload.userId ?? 'u-1',
    actorId: 'admin-1',
    payload: {
      userId: 'u-1',
      oldEmail: 'old@passatproekt.by',
      newEmail: 'new@passatproekt.by',
      status: 'active',
      revokeSessions: true,
      ...payload,
    } as UserEmailChangedPayload,
    createdAt,
  };
}

describe('UserEmailChangedHandler (#2043)', () => {
  it('помечен critical=true и при revokeSessions=true гасит сессии, sid, admin-exp и ставит стоп-лист', async () => {
    const authRepository = {
      revokeSessionsBefore: vi.fn(async () => ['sid-1', 'sid-2']),
    };
    const revokedUsers = {
      revokeSession: vi.fn(async () => undefined),
      setAdminModeOff: vi.fn(async () => undefined),
      revoke: vi.fn(async () => undefined),
    };
    const handler = new UserEmailChangedHandler(authRepository as never, revokedUsers as never);

    expect(UserEmailChangedHandler.critical).toBe(true);
    expect(UserEmailChangedHandler.eventType).toBe(DIRECTORY_EVENTS.USER_EMAIL_CHANGED);

    await handler.handle(makeEvent({ userId: 'u-1', revokeSessions: true }));

    const expectedAt = new Date('2026-12-30T12:00:00.000Z');
    expect(authRepository.revokeSessionsBefore).toHaveBeenCalledWith('u-1', expectedAt);
    expect(revokedUsers.revokeSession).toHaveBeenCalledWith('sid-1');
    expect(revokedUsers.revokeSession).toHaveBeenCalledWith('sid-2');
    expect(revokedUsers.setAdminModeOff).toHaveBeenCalledWith('sid-1');
    expect(revokedUsers.setAdminModeOff).toHaveBeenCalledWith('sid-2');
    expect(revokedUsers.revoke).toHaveBeenCalledWith('u-1', expectedAt);
  });

  it('не отзывает сессии для приглашённого или уволенного (revokeSessions=false)', async () => {
    const authRepository = { revokeSessionsBefore: vi.fn() };
    const revokedUsers = {
      revokeSession: vi.fn(),
      setAdminModeOff: vi.fn(),
      revoke: vi.fn(),
    };
    const handler = new UserEmailChangedHandler(authRepository as never, revokedUsers as never);

    await handler.handle(makeEvent({ userId: 'u-2', status: 'invited', revokeSessions: false }));

    expect(authRepository.revokeSessionsBefore).not.toHaveBeenCalled();
    expect(revokedUsers.revoke).not.toHaveBeenCalled();
  });

  it('при keepSessionId (смена себе) отзывает только чужие сессии до eventAt, ставит marginSeconds=-1 и не дублирует событие на ретрае', async () => {
    const keepSid = '33333333-3333-4333-8333-333333333333';
    const authRepository = {
      revokeOtherSessionsBefore: vi
        .fn()
        .mockResolvedValueOnce({
          newlyRevokedIds: ['sid-other-1'],
          allRevokedIds: ['sid-other-1'],
        })
        // Повтор доставки после сбоя Redis: newlyRevokedIds пуст, но allRevokedIds сохранён в 20-мин окне.
        .mockResolvedValueOnce({
          newlyRevokedIds: [],
          allRevokedIds: ['sid-other-1'],
        }),
      revokeSessionsBefore: vi.fn(),
    };
    const revokedUsers = {
      revokeSession: vi.fn(async () => undefined),
      setAdminModeOff: vi.fn(async () => undefined),
      revoke: vi.fn(async () => undefined),
    };
    const txMock = {} as never;
    const txRunner = { run: vi.fn(async (fn: (tx: never) => Promise<unknown>) => fn(txMock)) };
    const eventBus = { emit: vi.fn(async () => undefined) };
    const handler = new UserEmailChangedHandler(
      authRepository as never,
      revokedUsers as never,
      txRunner as never,
      eventBus as never,
    );

    const expectedAt = new Date('2026-12-30T12:00:00.000Z');
    await handler.handle(
      makeEvent({ userId: 'u-1', revokeSessions: true, keepSessionId: keepSid }),
    );

    expect(authRepository.revokeOtherSessionsBefore).toHaveBeenCalledWith(
      'u-1',
      expectedAt,
      keepSid,
      txMock,
    );
    expect(authRepository.revokeSessionsBefore).not.toHaveBeenCalled();
    expect(eventBus.emit).toHaveBeenCalledTimes(1);
    expect(eventBus.emit).toHaveBeenCalledWith(
      txMock,
      DIRECTORY_EVENTS.USER_SESSIONS_REVOKED,
      { userId: 'u-1', allowReauth: true, revokedSessionIds: ['sid-other-1'] },
      expect.objectContaining({ actorId: 'u-1', aggregateId: 'u-1' }),
    );
    expect(revokedUsers.revokeSession).toHaveBeenCalledWith('sid-other-1');
    expect(revokedUsers.setAdminModeOff).toHaveBeenCalledWith('sid-other-1');
    expect(revokedUsers.revoke).toHaveBeenCalledWith('u-1', expectedAt, { marginSeconds: -1 });

    // Вторая попытка (ретрай после сбоя Redis): дубль USER_SESSIONS_REVOKED не пишется, но Redis-отзыв дозаписывается.
    await handler.handle(
      makeEvent({ userId: 'u-1', revokeSessions: true, keepSessionId: keepSid }),
    );
    expect(eventBus.emit).toHaveBeenCalledTimes(1);
    expect(revokedUsers.revokeSession).toHaveBeenCalledTimes(2);
    expect(revokedUsers.setAdminModeOff).toHaveBeenCalledTimes(2);
  });
});
