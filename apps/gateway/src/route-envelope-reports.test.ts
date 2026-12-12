import { describe, expect, it, vi } from 'vitest';
import type { Server } from 'socket.io';
import { REPORT_EVENTS, type RealtimeEnvelope } from '@nodus/contracts';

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
    ts: '2026-12-12T10:00:00Z',
    type,
    actorId: 'u-actor',
    payload,
  };
}

/** Тесты маршрутизации событий модуля «Отчёты» в WS-gateway (#1466, I8/I9). */
describe('routeEnvelope — report.* (#1466)', () => {
  const store = {} as MembershipStore;

  it('общедоступный отчёт/шаблон с realtimeBroadcast=true уходит в PRESENCE_ROOM с суженным payload', async () => {
    const { io, emitted } = makeIo();
    await routeEnvelope(
      io,
      store,
      makeEnvelope(REPORT_EVENTS.UPDATED, {
        reportId: 'r-1',
        section: 'templates',
        revision: 3,
        projectId: 'secret-should-not-leak',
        realtimeBroadcast: true,
      }),
    );

    expect(emitted).toHaveLength(1);
    expect(emitted[0]!.room).toBe(PRESENCE_ROOM);
    expect(emitted[0]!.event).toBe(REPORT_EVENTS.UPDATED);
    expect((emitted[0]!.data as RealtimeEnvelope).payload).toEqual({
      reportId: 'r-1',
      section: 'templates',
      revision: 3,
    });
  });

  it('личный или закрытый отчёт уходит строго адресно в user-комнаты audience и не содержит audience в payload', async () => {
    const { io, emitted } = makeIo();
    await routeEnvelope(
      io,
      store,
      makeEnvelope(REPORT_EVENTS.ACCESS_CHANGED, {
        reportId: 'r-priv',
        section: 'personal',
        audience: ['u-owner', 'u-peer'],
      }),
    );

    expect(emitted).toHaveLength(1);
    expect(emitted[0]!.room).toEqual([userRoom('u-owner'), userRoom('u-peer')]);
    const sentPayload = (emitted[0]!.data as RealtimeEnvelope).payload as Record<string, unknown>;
    expect(sentPayload).toEqual({ reportId: 'r-priv', section: 'personal' });
    expect(sentPayload.audience).toBeUndefined();
  });
});
