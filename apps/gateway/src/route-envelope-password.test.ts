import { describe, expect, it, vi } from 'vitest';
import type { Server } from 'socket.io';
import type { RealtimeEnvelope } from '@nodus/contracts';

import { LocalRevocationCache } from './revoked.js';
import {
  routeEnvelope,
  USER_EMAIL_CHANGED_EVENT,
  USER_PASSWORD_CHANGED_EVENT,
  USER_PASSWORD_RESET_ISSUED_EVENT,
  USER_SESSION_REVOKED_EVENT,
} from './route-envelope.js';
import type { MembershipStore } from './membership.js';

/** Парольные события (#101): доступ закрывается сразу, включая реалтайм —
 *  выпуск reset-ссылки и фактическая смена пароля рвут сокеты пользователя. */
describe('routeEnvelope: парольные события (#101)', () => {
  const USER = '00000000-0000-4000-8000-0000000000a1';

  function envelope(type: string, payload: Record<string, unknown>): RealtimeEnvelope {
    return { type, payload, seq: 1, ts: '2026-11-24T00:00:00.000Z' };
  }

  it('password_reset_issued и password_changed отключают сокеты с закрытием транспорта и шлют auth:revoked', async () => {
    const disconnectSockets = vi.fn();
    const inRoom = vi.fn(() => ({ disconnectSockets }));
    const emitted: Array<{ room: string; type: string; payload: unknown }> = [];
    const to = vi.fn((room: string) => ({
      emit: (type: string, payload: unknown) => emitted.push({ room, type, payload }),
    }));
    const io = { in: inRoom, to } as unknown as Server;
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };

    await routeEnvelope(io, store, envelope(USER_PASSWORD_RESET_ISSUED_EVENT, { userId: USER }));

    expect(inRoom).toHaveBeenCalledWith(`user:${USER}`);
    expect(disconnectSockets).toHaveBeenCalledWith(true);
    expect(emitted).toContainEqual({
      room: `user:${USER}`,
      type: 'auth:revoked',
      payload: { reason: 'password_reset' },
    });

    await routeEnvelope(io, store, envelope(USER_PASSWORD_CHANGED_EVENT, { userId: USER }));

    expect(inRoom).toHaveBeenCalledTimes(2);
    expect(disconnectSockets).toHaveBeenCalledTimes(2);
    expect(emitted).toContainEqual({
      room: `user:${USER}`,
      type: 'auth:revoked',
      payload: { reason: 'password_changed' },
    });
  });

  it('W1-04/W1-07: session_revoked рвёт только комнату session:<sid>, шлёт auth:revoked и ставит watermark', async () => {
    const disconnectSockets = vi.fn();
    const inRoom = vi.fn(() => ({ disconnectSockets }));
    const emitted: Array<{ room: string; type: string; payload: unknown }> = [];
    const to = vi.fn((room: string) => ({
      emit: (type: string, payload: unknown) => emitted.push({ room, type, payload }),
    }));
    const io = { in: inRoom, to } as unknown as Server;
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    const localRevocations = new LocalRevocationCache();
    const sid = '00000000-0000-4000-8000-0000000000S1';

    await routeEnvelope(
      io,
      store,
      envelope(USER_SESSION_REVOKED_EVENT, { userId: USER, sessionId: sid }),
      localRevocations,
    );

    expect(inRoom).toHaveBeenCalledWith(`session:${sid.toLowerCase()}`);
    expect(disconnectSockets).toHaveBeenCalledWith(true);
    expect(emitted).toContainEqual({
      room: `session:${sid.toLowerCase()}`,
      type: 'auth:revoked',
      payload: { reason: 'session_revoked' },
    });
    expect(localRevocations.isRevoked(USER, 9999, sid)).toBe(true);
  });

  it('user.email_changed (#2043): рвёт сокеты с auth:revoked только при revokeSessions=true', async () => {
    const disconnectSockets = vi.fn();
    const inRoom = vi.fn(() => ({ disconnectSockets }));
    const emitted: Array<{ room: string; type: string; payload: unknown }> = [];
    const to = vi.fn((room: string) => ({
      emit: (type: string, payload: unknown) => emitted.push({ room, type, payload }),
    }));
    const io = { in: inRoom, to } as unknown as Server;
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    const localRevocations = new LocalRevocationCache();
    const onUserRevoked = vi.fn();

    await routeEnvelope(
      io,
      store,
      envelope(USER_EMAIL_CHANGED_EVENT, {
        userId: USER,
        oldEmail: 'old@passatproekt.by',
        newEmail: 'new@passatproekt.by',
        status: 'invited',
        revokeSessions: false,
      }),
      localRevocations,
      onUserRevoked,
    );
    expect(inRoom).not.toHaveBeenCalled();
    expect(emitted).toHaveLength(0);
    expect(onUserRevoked).not.toHaveBeenCalled();

    await routeEnvelope(
      io,
      store,
      envelope(USER_EMAIL_CHANGED_EVENT, {
        userId: USER,
        oldEmail: 'old@passatproekt.by',
        newEmail: 'new@passatproekt.by',
        status: 'active',
        revokeSessions: true,
      }),
      localRevocations,
      onUserRevoked,
    );
    expect(inRoom).toHaveBeenCalledWith(`user:${USER}`);
    expect(disconnectSockets).toHaveBeenCalledWith(true);
    expect(emitted).toContainEqual({
      room: `user:${USER}`,
      type: 'auth:revoked',
      payload: { reason: 'email_changed' },
    });
    expect(onUserRevoked).toHaveBeenCalledWith(USER);

    // Смена собственного логина с keepSessionId шлёт auth:reauth в текущую сессию без жёсткого auth:revoked
    // и выставляет локальный watermark на eventSec - 1, чтобы свежий JWT той же секунды не само-отзывался.
    inRoom.mockClear();
    disconnectSockets.mockClear();
    emitted.length = 0;
    onUserRevoked.mockClear();
    const keepSid = '33333333-3333-4333-8333-333333333333';
    const keepSessionRevocations = new LocalRevocationCache();
    const selfEvent = envelope(USER_EMAIL_CHANGED_EVENT, {
      userId: USER,
      oldEmail: 'old@passatproekt.by',
      newEmail: 'new@passatproekt.by',
      status: 'active',
      revokeSessions: true,
      keepSessionId: keepSid,
    });
    const eventSec = Math.floor(Date.parse(selfEvent.ts) / 1000);
    await routeEnvelope(io, store, selfEvent, keepSessionRevocations, onUserRevoked);
    expect(inRoom).toHaveBeenCalledWith(`session:${keepSid}`);
    expect(disconnectSockets).toHaveBeenCalledWith(true);
    expect(emitted).toEqual([
      {
        room: `session:${keepSid}`,
        type: 'auth:reauth',
        payload: { reason: 'email_changed' },
      },
    ]);
    expect(onUserRevoked).not.toHaveBeenCalled();
    expect(keepSessionRevocations.isRevoked(USER, eventSec, keepSid)).toBe(false);
    expect(keepSessionRevocations.isRevoked(USER, eventSec - 1, keepSid)).toBe(true);
  });
});
