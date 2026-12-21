import { describe, expect, it, vi } from 'vitest';
import { DIRECTORY_EVENTS } from '@nodus/contracts';

import { PasswordCredentialEventsHandler } from './password-credential-events.handler.js';

/** Сброс пароля гасит сессии и access-токены подписчиком auth (#101). */
describe('PasswordCredentialEventsHandler (#101)', () => {
  it('выпуск reset-ссылки: сессии до события + стоп-лист access-токенов', async () => {
    const auth = { revokeSessionsBefore: vi.fn(async () => undefined) };
    const revokedUsers = { revoke: vi.fn(async () => undefined) };
    const handler = new PasswordCredentialEventsHandler(auth as never, revokedUsers as never);
    const createdAt = '2026-11-23T10:00:00.000Z';

    await handler.handle({
      id: 'event-1',
      type: DIRECTORY_EVENTS.USER_PASSWORD_RESET_ISSUED,
      payload: { userId: 'user-1' },
      createdAt,
    } as never);

    expect(auth.revokeSessionsBefore).toHaveBeenCalledWith('user-1', new Date(createdAt));
    expect(revokedUsers.revoke).toHaveBeenCalledWith('user-1', new Date(createdAt));
    expect(PasswordCredentialEventsHandler.eventTypes).toEqual([
      DIRECTORY_EVENTS.USER_PASSWORD_RESET_ISSUED,
      DIRECTORY_EVENTS.USER_PASSWORD_CHANGED,
    ]);
  });

  it('смена пароля: гасит сессии (в т.ч. по sid) и ставит стоп-лист с marginSeconds=-1 (#1486, W1-03)', async () => {
    const auth = { revokeSessionsBefore: vi.fn(async () => ['sid-old-1']) };
    const revokedUsers = {
      revoke: vi.fn(async () => undefined),
      revokeSession: vi.fn(async () => undefined),
    };
    const handler = new PasswordCredentialEventsHandler(auth as never, revokedUsers as never);
    const createdAt = '2026-11-23T10:00:00.000Z';

    await handler.handle({
      id: 'event-2',
      type: DIRECTORY_EVENTS.USER_PASSWORD_CHANGED,
      payload: { userId: 'user-1' },
      createdAt,
    } as never);

    expect(auth.revokeSessionsBefore).toHaveBeenCalledWith('user-1', new Date(createdAt));
    expect(revokedUsers.revokeSession).toHaveBeenCalledWith('sid-old-1');
    expect(revokedUsers.revoke).toHaveBeenCalledWith('user-1', new Date(createdAt), {
      marginSeconds: -1,
    });
  });

  it('ретрай после сбоя Redis повторно отзывает sid, возвращённые revokeSessionsBefore', async () => {
    const auth = { revokeSessionsBefore: vi.fn(async () => ['sid-old-1']) };
    const revokedUsers = {
      revoke: vi.fn(async () => undefined),
      revokeSession: vi
        .fn()
        .mockRejectedValueOnce(new Error('redis down'))
        .mockResolvedValueOnce(undefined),
    };
    const handler = new PasswordCredentialEventsHandler(auth as never, revokedUsers as never);
    const event = {
      id: 'event-retry',
      type: DIRECTORY_EVENTS.USER_PASSWORD_CHANGED,
      payload: { userId: 'user-1' },
      createdAt: '2026-11-23T10:00:00.000Z',
    };

    await expect(handler.handle(event as never)).rejects.toThrow('redis down');
    await handler.handle(event as never);
    expect(revokedUsers.revokeSession).toHaveBeenCalledTimes(2);
    expect(revokedUsers.revokeSession).toHaveBeenLastCalledWith('sid-old-1');
  });

  it('пустой payload — no-op', async () => {
    const auth = { revokeSessionsBefore: vi.fn() };
    const revokedUsers = { revoke: vi.fn() };
    const handler = new PasswordCredentialEventsHandler(auth as never, revokedUsers as never);
    await handler.handle({ payload: {}, createdAt: new Date().toISOString() } as never);
    expect(auth.revokeSessionsBefore).not.toHaveBeenCalled();
    expect(revokedUsers.revoke).not.toHaveBeenCalled();
  });
});
