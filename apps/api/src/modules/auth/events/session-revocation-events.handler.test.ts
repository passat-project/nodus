import { describe, expect, it, vi } from 'vitest';
import { DIRECTORY_EVENTS } from '@nodus/contracts';

import { SessionRevocationEventsHandler } from './session-revocation-events.handler.js';

/** Unit-тесты критичного обработчика отзыва одиночной и массовых сессий (W1-04, W1-07). */
describe('SessionRevocationEventsHandler', () => {
  it('USER_SESSION_REVOKED записывает sid в стоп-лист Redis', async () => {
    const revokedUsers = { revoke: vi.fn(), revokeSession: vi.fn() };
    const handler = new SessionRevocationEventsHandler(revokedUsers as never);

    await handler.handle({
      id: 'e1',
      type: DIRECTORY_EVENTS.USER_SESSION_REVOKED,
      actorId: 'u1',
      payload: { userId: 'u1', sessionId: 'sid-1' },
      createdAt: '2026-12-21T10:00:00.000Z',
    });

    expect(revokedUsers.revokeSession).toHaveBeenCalledWith('sid-1');
    expect(revokedUsers.revoke).not.toHaveBeenCalled();
  });

  it('USER_SESSIONS_REVOKED отзывает revokedSessionIds и ставит отсечку (margin 0 при allowReauth, 5 при logoutAll)', async () => {
    const revokedUsers = { revoke: vi.fn(), revokeSession: vi.fn() };
    const handler = new SessionRevocationEventsHandler(revokedUsers as never);
    const createdAt = '2026-12-21T10:00:00.000Z';

    await handler.handle({
      id: 'e2',
      type: DIRECTORY_EVENTS.USER_SESSIONS_REVOKED,
      actorId: 'u1',
      payload: { userId: 'u1', allowReauth: true, revokedSessionIds: ['sid-2', 'sid-3', 'sid-2'] },
      createdAt,
    });

    expect(revokedUsers.revokeSession).toHaveBeenCalledTimes(2);
    expect(revokedUsers.revokeSession).toHaveBeenCalledWith('sid-2');
    expect(revokedUsers.revokeSession).toHaveBeenCalledWith('sid-3');
    expect(revokedUsers.revoke).toHaveBeenCalledWith('u1', new Date(createdAt), {
      marginSeconds: -1,
    });

    await handler.handle({
      id: 'e3',
      type: DIRECTORY_EVENTS.USER_SESSIONS_REVOKED,
      actorId: 'u1',
      payload: { userId: 'u1' },
      createdAt,
    });
    expect(revokedUsers.revoke).toHaveBeenLastCalledWith('u1', new Date(createdAt), {
      marginSeconds: 5,
    });
  });

  it('#2018: USER_SESSIONS_REVOKED с clearAdminModeSessionId и clearedAdminExpSec вызывает условный сброс Redis', async () => {
    const revokedUsers = {
      revoke: vi.fn(),
      revokeSession: vi.fn(),
      setAdminModeOffIfBefore: vi.fn(),
    };
    const handler = new SessionRevocationEventsHandler(revokedUsers as never);
    await handler.handle({
      id: 'e4',
      type: DIRECTORY_EVENTS.USER_SESSIONS_REVOKED,
      actorId: 'u1',
      payload: {
        userId: 'u1',
        allowReauth: true,
        revokedSessionIds: [],
        clearAdminModeSessionId: 'sid-cur',
        clearedAdminExpSec: 1700003600,
      },
      createdAt: '2026-12-29T10:00:00.000Z',
    });
    expect(revokedUsers.setAdminModeOffIfBefore).toHaveBeenCalledWith('sid-cur', 1700003600);
  });
});
