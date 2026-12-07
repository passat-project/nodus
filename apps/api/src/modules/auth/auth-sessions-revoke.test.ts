import { describe, expect, it, vi } from 'vitest';
import { DIRECTORY_EVENTS } from '@nodus/contracts';

import { AuthService } from './auth.service.js';

/** Unit-тесты мгновенного отзыва access-токенов и WS-сокетов при logout-all / change-password (SEC-06). */
describe('AuthService session revocation (SEC-06)', () => {
  const makeService = () => {
    const authRepository = {
      findProfileById: vi.fn().mockResolvedValue({ email: 'u@nodus.by' }),
      findCredentialsByEmail: vi.fn().mockResolvedValue({ passwordHash: 'old-hash' }),
      updatePassword: vi.fn().mockResolvedValue(undefined),
      revokeAllSessions: vi.fn().mockResolvedValue(undefined),
    };
    const passwordService = {
      verify: vi.fn().mockResolvedValue(true),
      hash: vi.fn().mockResolvedValue('new-hash'),
    };
    const revokedUsers = { revoke: vi.fn().mockResolvedValue(undefined) };
    const eventBus = { emit: vi.fn().mockResolvedValue(undefined) };
    const txRunner = { run: vi.fn((fn: (tx: unknown) => Promise<unknown>) => fn({ tx: true })) };
    const service = new AuthService(
      {} as never,
      authRepository as never,
      {} as never,
      passwordService as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      revokedUsers as never,
      eventBus as never,
      txRunner as never,
    );
    return { service, authRepository, revokedUsers, eventBus };
  };

  it('logoutAll отзывает access-токены и эмитит USER_SESSIONS_REVOKED без allowReauth', async () => {
    const { service, authRepository, revokedUsers, eventBus } = makeService();
    await service.logoutAll('u1');
    expect(authRepository.revokeAllSessions).toHaveBeenCalledWith('u1');
    expect(revokedUsers.revoke).toHaveBeenCalledWith('u1');
    expect(eventBus.emit).toHaveBeenCalledWith(
      { tx: true },
      DIRECTORY_EVENTS.USER_SESSIONS_REVOKED,
      { userId: 'u1' },
      expect.objectContaining({ aggregateId: 'u1' }),
    );
  });

  it('changePassword отзывает старые access-токены и эмитит USER_SESSIONS_REVOKED с allowReauth=true', async () => {
    const { service, authRepository, revokedUsers, eventBus } = makeService();
    await service.changePassword('u1', 'old', 'new', 'sess-1');
    expect(authRepository.revokeAllSessions).toHaveBeenCalledWith('u1', 'sess-1');
    expect(revokedUsers.revoke).toHaveBeenCalledTimes(1);
    expect(eventBus.emit).toHaveBeenCalledWith(
      { tx: true },
      DIRECTORY_EVENTS.USER_SESSIONS_REVOKED,
      { userId: 'u1', allowReauth: true },
      expect.objectContaining({ aggregateId: 'u1' }),
    );
  });
});
