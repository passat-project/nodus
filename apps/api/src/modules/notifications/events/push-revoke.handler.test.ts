import { describe, expect, it, vi } from 'vitest';
import { DIRECTORY_EVENTS } from '@nodus/contracts';

import {
  PushRevokeOnDeactivatedHandler,
  PushRevokeOnEmailChangedHandler,
  PushRevokeOnPasswordChangedHandler,
  PushRevokeOnPasswordResetHandler,
  PushRevokeOnSessionRevokedHandler,
  PushRevokeOnSessionsRevokedHandler,
} from './push-revoke.handler.js';

function makeEvent<T>(type: string, payload: T) {
  return { id: 'evt-1', type, payload, actorId: 'actor-1', occurredAt: new Date() } as never;
}

describe('PushRevoke handlers (W14-05)', () => {
  it('отзывает push-подписки конкретной сессии по USER_SESSION_REVOKED', async () => {
    const webPush = { revokeForSession: vi.fn().mockResolvedValue(1) };
    const handler = new PushRevokeOnSessionRevokedHandler(webPush as never);

    await handler.handle(
      makeEvent(DIRECTORY_EVENTS.USER_SESSION_REVOKED, {
        userId: 'u-1',
        sessionId: '11111111-1111-4111-8111-111111111111',
      }),
    );

    expect(webPush.revokeForSession).toHaveBeenCalledWith(
      'u-1',
      '11111111-1111-4111-8111-111111111111',
    );
  });

  it('при USER_SESSIONS_REVOKED с allowReauth=true отзывает только отозванные сессии и legacy-подписки, иначе — все', async () => {
    const webPush = {
      revokeAllForUser: vi.fn().mockResolvedValue(2),
      revokeForSessions: vi.fn().mockResolvedValue(1),
    };
    const handler = new PushRevokeOnSessionsRevokedHandler(webPush as never);

    await handler.handle(
      makeEvent(DIRECTORY_EVENTS.USER_SESSIONS_REVOKED, {
        userId: 'u-1',
        allowReauth: true,
        revokedSessionIds: ['22222222-2222-4222-8222-222222222222'],
      }),
    );
    expect(webPush.revokeForSessions).toHaveBeenCalledWith(
      'u-1',
      ['22222222-2222-4222-8222-222222222222'],
      true,
    );

    // Смена пароля при единственной активной сессии (`revokedSessionIds: []`): чистим только legacy null, текущую не трогаем
    await handler.handle(
      makeEvent(DIRECTORY_EVENTS.USER_SESSIONS_REVOKED, {
        userId: 'u-1',
        allowReauth: true,
        revokedSessionIds: [],
      }),
    );
    expect(webPush.revokeForSessions).toHaveBeenCalledWith('u-1', [], true);

    await handler.handle(
      makeEvent(DIRECTORY_EVENTS.USER_SESSIONS_REVOKED, {
        userId: 'u-1',
        allowReauth: false,
      }),
    );
    expect(webPush.revokeAllForUser).toHaveBeenCalledWith('u-1');
  });

  it('отзывает все подписки при деактивации, сбросе и смене пароля', async () => {
    const webPush = { revokeAllForUser: vi.fn().mockResolvedValue(1) };
    await new PushRevokeOnDeactivatedHandler(webPush as never).handle(
      makeEvent(DIRECTORY_EVENTS.USER_DEACTIVATED, { userId: 'u-1' }),
    );
    await new PushRevokeOnPasswordResetHandler(webPush as never).handle(
      makeEvent(DIRECTORY_EVENTS.USER_PASSWORD_RESET_ISSUED, { userId: 'u-2' }),
    );
    await new PushRevokeOnPasswordChangedHandler(webPush as never).handle(
      makeEvent(DIRECTORY_EVENTS.USER_PASSWORD_CHANGED, { userId: 'u-3' }),
    );
    await new PushRevokeOnEmailChangedHandler(webPush as never).handle(
      makeEvent(DIRECTORY_EVENTS.USER_EMAIL_CHANGED, { userId: 'u-4', revokeSessions: true }),
    );
    await new PushRevokeOnEmailChangedHandler(webPush as never).handle(
      makeEvent(DIRECTORY_EVENTS.USER_EMAIL_CHANGED, { userId: 'u-5', revokeSessions: false }),
    );
    expect(webPush.revokeAllForUser).toHaveBeenCalledTimes(4);
    expect(webPush.revokeAllForUser).toHaveBeenCalledWith('u-4');
    expect(webPush.revokeAllForUser).not.toHaveBeenCalledWith('u-5');
  });
});
