import { describe, expect, it, vi } from 'vitest';

import {
  PushRevokeOnDeactivatedHandler,
  PushRevokeOnPasswordChangedHandler,
  PushRevokeOnPasswordResetHandler,
  PushRevokeOnSessionsRevokedHandler,
} from './push-revoke.handler.js';

describe('PushRevoke*Handler (отзыв push-подписок при событиях безопасности, #1283)', () => {
  it('отзывает все подписки пользователя при деактивации, logout-all, сбросе и смене пароля', async () => {
    const webPush = { revokeAllForUser: vi.fn().mockResolvedValue(2) };
    const handlers = [
      new PushRevokeOnDeactivatedHandler(webPush as never),
      new PushRevokeOnSessionsRevokedHandler(webPush as never),
      new PushRevokeOnPasswordResetHandler(webPush as never),
      new PushRevokeOnPasswordChangedHandler(webPush as never),
    ];

    for (const [idx, handler] of handlers.entries()) {
      const userId = `user-${idx}`;
      await handler.handle({ payload: { userId } } as never);
      expect(webPush.revokeAllForUser).toHaveBeenCalledWith(userId);
    }
    expect(webPush.revokeAllForUser).toHaveBeenCalledTimes(4);
  });
});
