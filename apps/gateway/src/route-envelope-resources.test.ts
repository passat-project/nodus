import { describe, expect, it, vi } from 'vitest';
import type { Server } from 'socket.io';
import { CALENDAR_EVENTS, RESOURCE_EVENTS, type RealtimeEnvelope } from '@nodus/contracts';

import type { MembershipStore } from './membership.ts';
import { PRESENCE_ROOM, userRoom } from './rooms.ts';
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

  it('resource.booking_return_due НЕ рассылается в PRESENCE_ROOM даже при наличии typeId', async () => {
    const { io, emitted } = makeIo();
    await routeEnvelope(
      io,
      store,
      makeEnvelope(RESOURCE_EVENTS.BOOKING_RETURN_DUE, {
        bookingId: 'bk-due',
        resourceId: 'res-due',
        typeId: 'rt-due',
        resourceName: 'Тепловизор',
        holderUserId: 'u-1',
        endsAt: '2026-12-15T10:00:00Z',
      }),
    );
    expect(emitted).toHaveLength(0);
  });
});

describe('routeEnvelope — calendar.* (#471)', () => {
  const store = {} as MembershipStore;

  it('calendar.event_changed для личной/командной встречи уходит строго в user-комнаты audience', async () => {
    const { io, emitted } = makeIo();
    await routeEnvelope(
      io,
      store,
      makeEnvelope(CALENDAR_EVENTS.EVENT_CHANGED, {
        eventId: 'ev-1',
        change: 'updated',
        isCompanyEvent: false,
        audience: ['u-1', 'u-2'],
        secretTitle: 'Не должно утечь',
      }),
    );
    expect(emitted).toHaveLength(1);
    expect(emitted[0]!.room).toEqual([userRoom('u-1'), userRoom('u-2')]);
    const out = emitted[0]!.data as RealtimeEnvelope;
    expect(out.payload).toEqual({ eventId: 'ev-1', change: 'updated', isCompanyEvent: false });
  });

  it('calendar.event_changed при снятии флага события компании шлёт broadcast в PRESENCE_ROOM и адресный inAudience в audience', async () => {
    const { io, emitted } = makeIo();
    await routeEnvelope(
      io,
      store,
      makeEnvelope(CALENDAR_EVENTS.EVENT_CHANGED, {
        eventId: 'ev-2',
        change: 'updated',
        isCompanyEvent: false,
        wasCompanyEvent: true,
        audience: ['u-1'],
      }),
    );
    expect(emitted).toHaveLength(2);
    expect(emitted[0]!.room).toBe(PRESENCE_ROOM);
    const broadcast = emitted[0]!.data as RealtimeEnvelope;
    expect(broadcast.actorId).toBeUndefined();
    expect(broadcast.payload).toEqual({
      eventId: 'ev-2',
      change: 'updated',
      isCompanyEvent: false,
      wasCompanyEvent: true,
    });
    expect(emitted[1]!.room).toBe(userRoom('u-1'));
    const targeted = emitted[1]!.data as RealtimeEnvelope;
    expect(targeted.actorId).toBeUndefined();
    expect(targeted.payload).toEqual({
      eventId: 'ev-2',
      change: 'updated',
      isCompanyEvent: false,
      wasCompanyEvent: true,
      inAudience: true,
    });
  });

  it('resource.type_changed и resource.changed пробрасывают affectsApproval=true без утечки лишних полей', async () => {
    const { io, emitted } = makeIo();
    await routeEnvelope(
      io,
      store,
      makeEnvelope(RESOURCE_EVENTS.TYPE_CHANGED, {
        typeId: 'rt-1',
        change: 'updated',
        affectsApproval: true,
        secretField: 'x',
      }),
    );
    await routeEnvelope(
      io,
      store,
      makeEnvelope(RESOURCE_EVENTS.CHANGED, {
        resourceId: 'res-1',
        typeId: 'rt-1',
        change: 'updated',
        affectsApproval: true,
        ownerUserId: 'u-1',
      }),
    );
    expect(emitted).toHaveLength(2);
    expect((emitted[0]!.data as RealtimeEnvelope).payload).toEqual({
      typeId: 'rt-1',
      change: 'updated',
      affectsApproval: true,
    });
    expect((emitted[1]!.data as RealtimeEnvelope).payload).toEqual({
      resourceId: 'res-1',
      typeId: 'rt-1',
      change: 'updated',
      affectsApproval: true,
    });
  });

  it('calendar.event_changed с change=rsvp для события компании уходит адресно в audience (без шторма)', async () => {
    const { io, emitted } = makeIo();
    await routeEnvelope(
      io,
      store,
      makeEnvelope(CALENDAR_EVENTS.EVENT_CHANGED, {
        eventId: 'ev-rsvp',
        change: 'rsvp',
        isCompanyEvent: true,
        audience: ['org-1', 'actor-1'],
      }),
    );
    expect(emitted).toHaveLength(1);
    expect(emitted[0]!.room).toEqual([userRoom('org-1'), userRoom('actor-1')]);
    const out = emitted[0]!.data as RealtimeEnvelope;
    expect(out.actorId).toBe('u-actor-secret');
  });

  it('calendar.work_calendar_changed рассылается в PRESENCE_ROOM с { year } без actorId и лишних полей', async () => {
    const { io, emitted } = makeIo();
    await routeEnvelope(
      io,
      store,
      makeEnvelope(CALENDAR_EVENTS.WORK_CALENDAR_CHANGED, {
        year: 2026,
        actorId: 'u-secret',
        extra: 'ignore',
      }),
    );
    expect(emitted).toHaveLength(1);
    expect(emitted[0]!.room).toBe(PRESENCE_ROOM);
    expect(emitted[0]!.event).toBe(CALENDAR_EVENTS.WORK_CALENDAR_CHANGED);
    const out = emitted[0]!.data as RealtimeEnvelope;
    expect(out.actorId).toBeUndefined();
    expect(out.payload).toEqual({ year: 2026 });
  });

  it('остальные calendar.* события gateway игнорирует', async () => {
    const { io, emitted } = makeIo();
    for (const type of [
      CALENDAR_EVENTS.INVITED,
      CALENDAR_EVENTS.EVENT_UPDATED,
      CALENDAR_EVENTS.EVENT_CANCELLED,
      CALENDAR_EVENTS.RSVP_CHANGED,
      CALENDAR_EVENTS.REMINDER_TRIGGERED,
      CALENDAR_EVENTS.RESOURCE_DETACHED,
    ]) {
      await routeEnvelope(
        io,
        store,
        makeEnvelope(type, { eventId: 'ev-3', recipientIds: ['u-1'] }),
      );
    }
    expect(emitted).toHaveLength(0);
  });
});
