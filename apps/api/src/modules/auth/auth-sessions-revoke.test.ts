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
      revokeAllSessions: vi.fn().mockResolvedValue(['sess-other']),
    };
    const passwordService = {
      verify: vi.fn().mockResolvedValue(true),
      hash: vi.fn().mockResolvedValue('new-hash'),
    };
    const revokedUsers = {
      revoke: vi.fn().mockResolvedValue(undefined),
      revokeSession: vi.fn().mockResolvedValue(undefined),
    };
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

  it('logoutAll отзывает access-токены и эмитит USER_SESSIONS_REVOKED без allowReauth в транзакции', async () => {
    const { service, authRepository, revokedUsers, eventBus } = makeService();
    await service.logoutAll('u1');
    expect(authRepository.revokeAllSessions).toHaveBeenCalledWith('u1', undefined, { tx: true });
    expect(revokedUsers.revoke).toHaveBeenCalledWith('u1');
    expect(revokedUsers.revokeSession).toHaveBeenCalledWith('sess-other');
    expect(eventBus.emit).toHaveBeenCalledWith(
      { tx: true },
      DIRECTORY_EVENTS.USER_SESSIONS_REVOKED,
      { userId: 'u1', revokedSessionIds: ['sess-other'] },
      expect.objectContaining({ aggregateId: 'u1' }),
    );
  });

  it('changePassword отзывает старые access-токены и эмитит USER_SESSIONS_REVOKED с allowReauth=true', async () => {
    const { service, authRepository, revokedUsers, eventBus } = makeService();
    await service.changePassword('u1', 'old', 'new', 'sess-1');
    expect(authRepository.revokeAllSessions).toHaveBeenCalledWith('u1', 'sess-1', { tx: true });
    expect(revokedUsers.revoke).toHaveBeenCalledWith('u1', expect.any(Date), {
      marginSeconds: -1,
    });
    expect(revokedUsers.revokeSession).toHaveBeenCalledWith('sess-other');
    expect(eventBus.emit).toHaveBeenCalledWith(
      { tx: true },
      DIRECTORY_EVENTS.USER_SESSIONS_REVOKED,
      {
        userId: 'u1',
        allowReauth: true,
        revokedSessionIds: ['sess-other'],
      },
      expect.objectContaining({ aggregateId: 'u1' }),
    );
  });

  it('revokeSession и logout отзывают sid в Redis и эмитят USER_SESSION_REVOKED (W1-04)', async () => {
    const authRepository = {
      findSessionById: vi.fn().mockResolvedValue({
        id: 'sess-2',
        userId: 'u1',
        refreshTokenHash: 'h1',
        previousRefreshTokenHash: null,
        revokedAt: null,
      }),
      revokeSession: vi.fn().mockResolvedValue(undefined),
    };
    const revokedUsers = { revokeSession: vi.fn().mockResolvedValue(undefined) };
    const eventBus = { emit: vi.fn().mockResolvedValue(undefined) };
    const txRunner = { run: vi.fn((fn: (tx: unknown) => Promise<unknown>) => fn({ tx: true })) };
    const service = new AuthService(
      {} as never,
      authRepository as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      revokedUsers as never,
      eventBus as never,
      txRunner as never,
    );

    await service.revokeSession('u1', 'sess-2', 'sess-1');
    expect(authRepository.revokeSession).toHaveBeenCalledWith('sess-2', { tx: true });
    expect(revokedUsers.revokeSession).toHaveBeenCalledWith('sess-2');
    expect(eventBus.emit).toHaveBeenCalledWith(
      { tx: true },
      DIRECTORY_EVENTS.USER_SESSION_REVOKED,
      { userId: 'u1', sessionId: 'sess-2' },
      expect.objectContaining({ aggregateId: 'sess-2' }),
    );
  });
});
