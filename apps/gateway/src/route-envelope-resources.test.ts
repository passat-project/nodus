import { describe, expect, it, vi } from 'vitest';
import type { Server } from 'socket.io';
import { RESOURCE_EVENTS, type RealtimeEnvelope } from '@nodus/contracts';

import type { MembershipStore } from './membership.ts';
import { PRESENCE_ROOM } from './rooms.ts';
import { routeEnvelope } from './route-envelope.ts';

/** Создаёт мок Socket.IO сервера, собирающий отправленные события для проверки тестов. */
function makeIo() {
  const emitted: { room: string | string[]; event: string; data: unknown }[] = [];
  const io = {
    to: vi.fn((room: string | string[]) => ({
      emit: vi.fn((event: string, data: unknown) => {
        emitted.push({ room, event, data });
      }),
    })),
  } as unknown as Server;
  return { io, emitted };
}

/** Формирует тестовый RealtimeEnvelope с заданным типом события и payload. */
function makeEnvelope(type: string, payload: Record<string, unknown>): RealtimeEnvelope {
  return {
    seq: 1,
    ts: '2026-12-13T10:00:00Z',
    type,
    actorId: 'u-actor-secret',
    payload,
  };
}

/** Тесты маршрутизации событий ресурсов в WS-gateway (#470, I8/I9). */
describe('routeEnvelope — resource.* (#470)', () => {
  const store = {} as MembershipStore;

  it('resource.type_changed уходит в PRESENCE_ROOM с { typeId, change } без actorId и лишних полей', async () => {
    const { io, emitted } = makeIo();
    await routeEnvelope(
      io,
      store,
      makeEnvelope(RESOURCE_EVENTS.TYPE_CHANGED, {
        typeId: 'rt-1',
        change: 'updated',
        extraSecret: 'leak',
      }),
    );

    expect(emitted).toHaveLength(1);
    expect(emitted[0]!.room).toBe(PRESENCE_ROOM);
    expect(emitted[0]!.event).toBe(RESOURCE_EVENTS.TYPE_CHANGED);
    const out = emitted[0]!.data as RealtimeEnvelope;
    expect(out.actorId).toBeUndefined();
    expect(out.payload).toEqual({ typeId: 'rt-1', change: 'updated' });
  });

  it('resource.type_changed игнорируется, если typeId не строка', async () => {
    const { io, emitted } = makeIo();
    await routeEnvelope(
      io,
      store,
      makeEnvelope(RESOURCE_EVENTS.TYPE_CHANGED, { typeId: 123, change: 'updated' }),
    );
    expect(emitted).toHaveLength(0);
  });

  it('resource.changed уходит в PRESENCE_ROOM с { resourceId, typeId, change } без actorId и лишних полей', async () => {
    const { io, emitted } = makeIo();
    await routeEnvelope(
      io,
      store,
      makeEnvelope(RESOURCE_EVENTS.CHANGED, {
        resourceId: 'res-1',
        typeId: 'rt-1',
        change: 'created',
        ownerUserId: 'u-owner',
      }),
    );

    expect(emitted).toHaveLength(1);
    expect(emitted[0]!.room).toBe(PRESENCE_ROOM);
    expect(emitted[0]!.event).toBe(RESOURCE_EVENTS.CHANGED);
    const out = emitted[0]!.data as RealtimeEnvelope;
    expect(out.actorId).toBeUndefined();
    expect(out.payload).toEqual({ resourceId: 'res-1', typeId: 'rt-1', change: 'created' });
  });

  it('resource.changed игнорируется, если resourceId или typeId не строка', async () => {
    const { io, emitted } = makeIo();
    await routeEnvelope(
      io,
      store,
      makeEnvelope(RESOURCE_EVENTS.CHANGED, {
        resourceId: null,
        typeId: 'rt-1',
        change: 'updated',
      }),
    );
    await routeEnvelope(
      io,
      store,
      makeEnvelope(RESOURCE_EVENTS.CHANGED, { resourceId: 'res-1', typeId: 42, change: 'updated' }),
    );
    expect(emitted).toHaveLength(0);
  });

  it('resource.booking_created (hideDetails: true) не сливает title/reason/holderUserId/actorId и прочие поля', async () => {
    const { io, emitted } = makeIo();
    await routeEnvelope(
      io,
      store,
      makeEnvelope(RESOURCE_EVENTS.BOOKING_CREATED, {
        bookingId: 'bk-1',
        resourceId: 'res-1',
        typeId: 'rt-1',
        resourceName: 'Конференц-зал',
        title: 'Секретные переговоры',
        reason: 'Личная встреча',
        startsAt: '2026-12-13T12:00:00Z',
        endsAt: '2026-12-13T13:00:00Z',
        holderUserId: 'u-holder',
        createdById: 'u-creator',
        decidedById: 'u-manager',
        hideDetails: true,
        approvalManagerUserIds: ['u-mgr-1'],
      }),
    );

    expect(emitted).toHaveLength(1);
    expect(emitted[0]!.room).toBe(PRESENCE_ROOM);
    expect(emitted[0]!.event).toBe(RESOURCE_EVENTS.BOOKING_CREATED);
    const out = emitted[0]!.data as RealtimeEnvelope;
    expect(out.actorId).toBeUndefined();
    expect(out.payload).toEqual({
      bookingId: 'bk-1',
      resourceId: 'res-1',
      typeId: 'rt-1',
    });
  });

  it('остальные resource.booking_* события также сужаются до { bookingId, resourceId, typeId }', async () => {
    const { io, emitted } = makeIo();
    for (const type of [
      RESOURCE_EVENTS.BOOKING_UPDATED,
      RESOURCE_EVENTS.BOOKING_STATUS_CHANGED,
      RESOURCE_EVENTS.BOOKING_CANCELLED,
    ]) {
      await routeEnvelope(
        io,
        store,
        makeEnvelope(type, {
          bookingId: 'bk-2',
          resourceId: 'res-2',
          typeId: 'rt-2',
          title: 'Секрет',
          reason: 'Причина',
          holderUserId: 'u-2',
        }),
      );
    }

    expect(emitted).toHaveLength(3);
    for (const entry of emitted) {
      expect(entry.room).toBe(PRESENCE_ROOM);
      const out = entry.data as RealtimeEnvelope;
      expect(out.actorId).toBeUndefined();
      expect(out.payload).toEqual({
        bookingId: 'bk-2',
        resourceId: 'res-2',
        typeId: 'rt-2',
      });
    }
  });
});
