import { describe, expect, it, vi } from 'vitest';
import { DIRECTORY_EVENTS } from '@nodus/contracts';

import { PasswordResetTokensRevocationHandler } from './password-reset-tokens-revocation.handler.js';

/** Unit-тесты отзыва активных reset-токенов по доменным событиям (W9-03). */
describe('PasswordResetTokensRevocationHandler (W9-03)', () => {
  it.each([
    DIRECTORY_EVENTS.USER_SESSIONS_REVOKED,
    DIRECTORY_EVENTS.USER_PASSWORD_CHANGED,
    DIRECTORY_EVENTS.USER_DEACTIVATED,
  ])('отзывает reset-токены до createdAt по событию %s', async (eventType) => {
    const invitations = { revokeActiveBefore: vi.fn(async () => 1) };
    const handler = new PasswordResetTokensRevocationHandler(invitations as never);
    const createdAt = '2026-12-21T12:00:00.000Z';

    await handler.handle({
      id: 'ev-1',
      type: eventType,
      actorId: 'u1',
      payload: { userId: '00000000-0000-4000-8000-0000000000A1' },
      createdAt,
    });

    expect(invitations.revokeActiveBefore).toHaveBeenCalledWith(
      '00000000-0000-4000-8000-0000000000a1',
      'reset',
      new Date(createdAt),
    );
  });

  it('пустой userId — no-op', async () => {
    const invitations = { revokeActiveBefore: vi.fn() };
    const handler = new PasswordResetTokensRevocationHandler(invitations as never);
    await handler.handle({
      id: 'ev-2',
      type: DIRECTORY_EVENTS.USER_SESSIONS_REVOKED,
      actorId: null,
      payload: {},
      createdAt: '2026-12-21T12:00:00.000Z',
    });
    expect(invitations.revokeActiveBefore).not.toHaveBeenCalled();
  });
});
