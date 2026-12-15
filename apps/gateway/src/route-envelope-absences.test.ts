import { describe, expect, it, vi } from 'vitest';
import type { Server } from 'socket.io';
import { ABSENCE_EVENTS, type RealtimeEnvelope } from '@nodus/contracts';

import type { MembershipStore } from './membership.ts';
import { PRESENCE_ROOM, userRoom } from './rooms.ts';
import { routeEnvelope } from './route-envelope.ts';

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

function makeEnvelope(type: string, payload: Record<string, unknown>): RealtimeEnvelope {
  return {
    seq: 1,
    ts: '2026-12-15T08:00:00Z',
    type,
    actorId: '00000000-0000-4000-8000-000000000001',
    payload,
  };
}

/** Тесты маршрутизации событий модуля «Отсутствия» в WS-gateway (#1485, I8/I9). */
describe('routeEnvelope — absence.* (#1485)', () => {
  it('settings_updated → presence, counters_changed → строго user-комнаты без audience, rejected не уходит', async () => {
    const { io, emitted } = makeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    const userA = '00000000-0000-4000-8000-000000000011';
    const userB = '00000000-0000-4000-8000-000000000012';

    await routeEnvelope(
      io,
      store,
      makeEnvelope(ABSENCE_EVENTS.SETTINGS_UPDATED, { updatedAt: '2026-12-15T08:00:00.000Z' }),
    );
    await routeEnvelope(
      io,
      store,
      makeEnvelope(ABSENCE_EVENTS.COUNTERS_CHANGED, {
        audience: [userA, userB],
        reason: 'reminder',
      }),
    );
    await routeEnvelope(
      io,
      store,
      makeEnvelope(ABSENCE_EVENTS.REJECTED, {
        absenceId: '00000000-0000-4000-8000-0000000000d1',
        userId: userA,
        type: 'vacation',
        startDate: '2026-12-20',
        endDate: '2026-12-25',
        decisionComment: 'Личная причина отказа',
      }),
    );

    expect(emitted).toHaveLength(2);
    expect(emitted[0]!.room).toBe(PRESENCE_ROOM);
    expect(emitted[0]!.event).toBe(ABSENCE_EVENTS.SETTINGS_UPDATED);
    expect((emitted[0]!.data as Partial<RealtimeEnvelope>).actorId).toBeUndefined();
    expect(emitted[1]!.room).toEqual([userRoom(userA), userRoom(userB)]);
    expect(emitted[1]!.event).toBe(ABSENCE_EVENTS.COUNTERS_CHANGED);
    const countersPayload = (emitted[1]!.data as RealtimeEnvelope).payload as Record<
      string,
      unknown
    >;
    expect(countersPayload).toEqual({ reason: 'reminder' });
    expect(countersPayload.audience).toBeUndefined();
    expect(emitted.every((entry) => entry.event !== ABSENCE_EVENTS.REJECTED)).toBe(true);
    expect(store.memberIds).not.toHaveBeenCalled();
  });
});
