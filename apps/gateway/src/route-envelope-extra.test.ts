import { describe, expect, it, vi } from 'vitest';
import type { Server } from 'socket.io';
import {
  DIRECTORY_BROADCAST_EVENTS,
  DIRECTORY_EVENTS,
  type RealtimeEnvelope,
} from '@nodus/contracts';

import {
  ROLE_ACCESS_CHANGED_EVENT,
  routeEnvelope,
  USER_DEACTIVATED_EVENT,
  USER_SESSIONS_REVOKED_EVENT,
} from './route-envelope.js';
import type { MembershipStore } from './membership.js';

const CONV = '00000000-0000-4000-8000-0000000000c1';
const USER_A = '00000000-0000-4000-8000-0000000000a1';
const USER_B = '00000000-0000-4000-8000-0000000000a2';

/** Фиктивный Socket.IO сервер для перехвата маршрутизации доменных конвертов. */
function fakeIo() {
  const calls: { room: string; type: string; envelope: RealtimeEnvelope; except?: string }[] = [];
  const io = {
    to(target: string | string[]) {
      const rooms = Array.isArray(target) ? target : [target];
      return {
        emit(type: string, envelope: RealtimeEnvelope) {
          for (const room of rooms) calls.push({ room, type, envelope });
        },
        except(excluded: string) {
          return {
            emit(type: string, envelope: RealtimeEnvelope) {
              for (const room of rooms) calls.push({ room, type, envelope, except: excluded });
            },
          };
        },
      };
    },
  } as unknown as Server;
  return { io, calls };
}

/** Фабрика тестового realtime-конверта с фиксированным seq и меткой времени. */
function envelope(type: string, payload: Record<string, unknown>): RealtimeEnvelope {
  return { type, payload, seq: 1, ts: '2026-09-25T00:00:00.000Z' };
}

describe('routeEnvelope (дополнительные домены: стикеры, отзывы, реестры, голос)', () => {
  it('chat.sticker_* (#318): корпоративный пак — всем, личный — аудитории, установка — себе', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    const pack = { packId: 'p1', title: 'Пак', actorId: USER_A };

    await routeEnvelope(
      io,
      store,
      envelope('chat.sticker_pack_created', { ...pack, scope: 'corporate', audience: [] }),
    );
    await routeEnvelope(
      io,
      store,
      envelope('chat.sticker_added', {
        ...pack,
        stickerId: 's1',
        scope: 'personal',
        audience: [USER_A, USER_B],
      }),
    );
    await routeEnvelope(
      io,
      store,
      envelope('chat.sticker_pack_installed', { packId: 'p1', userId: USER_B }),
    );
    // Личный без аудитории (старый формат payload) — не рассылаем никому.
    await routeEnvelope(
      io,
      store,
      envelope('chat.sticker_pack_deleted', { ...pack, scope: 'personal' }),
    );

    expect(calls.map((c) => [c.type, c.room])).toEqual([
      ['chat.sticker_pack_created', 'presence'],
      ['chat.sticker_added', `user:${USER_A}`],
      ['chat.sticker_added', `user:${USER_B}`],
      ['chat.sticker_pack_installed', `user:${USER_B}`],
    ]);
    // Список адресатов (кто установил чужой пак) клиенту не уходит.
    for (const call of calls) {
      expect(call.envelope.payload).not.toHaveProperty('audience');
    }
    expect(calls[1]?.envelope.payload).toMatchObject({ packId: 'p1', stickerId: 's1' });
  });

  it('неизвестный доменный тип (стрим общий) — игнор без ошибок', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    await routeEnvelope(io, store, envelope('file.preview_ready', { fileId: 'f1' }));
    expect(calls).toHaveLength(0);
  });

  it('directory.user.deactivated: все сокеты пользователя отключаются (с закрытием транспорта)', async () => {
    const { io, calls } = fakeIo();
    const disconnectSockets = vi.fn();
    const inRoom = vi.fn(() => ({ disconnectSockets }));
    (io as unknown as { in: typeof inRoom }).in = inRoom;
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };

    await routeEnvelope(io, store, envelope(USER_DEACTIVATED_EVENT, { userId: USER_B }));

    expect(inRoom).toHaveBeenCalledWith(`user:${USER_B}`);
    expect(disconnectSockets).toHaveBeenCalledWith(true);
    // Жёсткий отзыв: сокеты получают auth:revoked (локальный выход), затем
    // обезличенный сигнал инвалидации уходит в presence (#1589) без утечки userId/actorId.
    expect(calls).toEqual([
      {
        room: `user:${USER_B}`,
        type: 'auth:revoked',
        envelope: { reason: 'user_deactivated' } as never,
      },
      {
        room: 'presence',
        type: USER_DEACTIVATED_EVENT,
        envelope: expect.objectContaining({ type: USER_DEACTIVATED_EVENT, payload: {} }),
      },
    ]);
  });

  it('directory.user.deactivated без userId — ничего не отключаем', async () => {
    const { io } = fakeIo();
    const inRoom = vi.fn();
    (io as unknown as { in: typeof inRoom }).in = inRoom;
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };

    await routeEnvelope(io, store, envelope(USER_DEACTIVATED_EVENT, {}));

    expect(inRoom).not.toHaveBeenCalled();
  });

  it('directory.user.sessions_revoked и directory.role.access_changed рвут WS и шлют auth:reauth (SEC-06, SEC-18)', async () => {
    const { io, calls } = fakeIo();
    const disconnectSockets = vi.fn();
    const inRoom = vi.fn(() => ({ disconnectSockets }));
    (io as unknown as { in: typeof inRoom }).in = inRoom;
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };

    await routeEnvelope(
      io,
      store,
      envelope(USER_SESSIONS_REVOKED_EVENT, { userId: USER_A, allowReauth: true }),
    );
    await routeEnvelope(
      io,
      store,
      envelope(ROLE_ACCESS_CHANGED_EVENT, {
        roleId: 'r1',
        reason: 'permissions',
        userIds: [USER_B],
      }),
    );

    expect(calls.map((c) => [c.type, c.room])).toEqual([
      ['auth:reauth', `user:${USER_A}`],
      ['auth:reauth', `user:${USER_B}`],
    ]);
    expect(inRoom).toHaveBeenCalledWith(`user:${USER_A}`);
    expect(inRoom).toHaveBeenCalledWith(`user:${USER_B}`);
    expect(disconnectSockets).toHaveBeenCalledTimes(2);
  });

  it('directory.user.sessions_revoked без allowReauth и revokedSessionIds шлют auth:revoked затронутым сессиям', async () => {
    const { io, calls } = fakeIo();
    const disconnectSockets = vi.fn();
    const inRoom = vi.fn(() => ({ disconnectSockets }));
    (io as unknown as { in: typeof inRoom }).in = inRoom;
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    const sid = '00000000-0000-4000-8000-0000000000s1';

    await routeEnvelope(io, store, envelope(USER_SESSIONS_REVOKED_EVENT, { userId: USER_B }));
    expect(calls).toContainEqual({
      room: `user:${USER_B}`,
      type: 'auth:revoked',
      envelope: { reason: 'sessions_revoked' } as never,
    });

    calls.length = 0;
    await routeEnvelope(
      io,
      store,
      envelope(USER_SESSIONS_REVOKED_EVENT, {
        userId: USER_A,
        allowReauth: true,
        revokedSessionIds: [sid],
      }),
    );
    expect(calls).toContainEqual({
      room: `session:${sid.toLowerCase()}`,
      type: 'auth:revoked',
      envelope: { reason: 'session_revoked' } as never,
    });
    expect(calls).toContainEqual({
      room: `user:${USER_A}`,
      type: 'auth:reauth',
      envelope: { reason: 'password_changed' } as never,
    });
  });

  it('registry.* (CTR-05): открытые — широковещательно в presence с суженным payload; закрытые — только audience', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };

    await routeEnvelope(
      io,
      store,
      envelope('registry.row_updated', {
        registryId: 'reg-1',
        rowId: 'row-1',
        secretField: 'leak',
        realtimeBroadcast: true,
      }),
    );
    await routeEnvelope(
      io,
      store,
      envelope('registry.row_created', {
        registryId: 'reg-2',
        rowId: 'row-2',
        audience: [USER_A],
      }),
    );

    expect(calls.map((c) => c.room)).toEqual(['presence', `user:${USER_A}`]);
    expect(calls[0]!.envelope.payload).toEqual({ registryId: 'reg-1' });
    expect(calls[1]!.envelope.payload).toEqual({ registryId: 'reg-2' });
  });

  it('chat.voice_transcribed (#1241): маршрутизируется в комнату беседы', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    await routeEnvelope(
      io,
      store,
      envelope('chat.voice_transcribed', {
        conversationId: CONV,
        messageId: 'm1',
        attachmentId: 'a1',
      }),
    );
    expect(calls.map((c) => c.room)).toEqual([`conv:${CONV}`]);
  });

  it('chat.user_state_changed (#1511): маршрутизируется строго в личную комнату userId', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    await routeEnvelope(
      io,
      store,
      envelope('chat.user_state_changed', { userId: USER_A, conversationId: CONV }),
    );
    expect(calls.map((c) => [c.type, c.room])).toEqual([
      ['chat.user_state_changed', `user:${USER_A}`],
    ]);
  });

  it('DIRECTORY_BROADCAST_EVENTS (W9-14): роли, приглашения и перестановка дерева уходят в presence обезличенными', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    const sampleEvents = [
      DIRECTORY_EVENTS.INVITATION_CREATED,
      DIRECTORY_EVENTS.DEPARTMENT_REORDERED,
      DIRECTORY_EVENTS.ROLE_CREATED,
      DIRECTORY_EVENTS.ROLE_UPDATED,
      DIRECTORY_EVENTS.ROLE_DELETED,
      DIRECTORY_EVENTS.ROLE_PERMISSIONS_CHANGED,
      DIRECTORY_EVENTS.ROLE_MEMBERS_CHANGED,
    ];

    for (const type of sampleEvents) {
      expect(DIRECTORY_BROADCAST_EVENTS).toContain(type);
      await routeEnvelope(io, store, {
        ...envelope(type, { userId: USER_A, email: 'secret@nodus.by', roleId: 'r-1' }),
        actorId: USER_B,
      });
    }

    expect(calls).toHaveLength(sampleEvents.length);
    for (const [idx, type] of sampleEvents.entries()) {
      expect(calls[idx]).toEqual({
        room: 'presence',
        type,
        envelope: {
          type,
          payload: {},
          seq: 1,
          ts: '2026-09-25T00:00:00.000Z',
        },
      });
      expect(calls[idx]!.envelope).not.toHaveProperty('actorId');
    }
  });
});
