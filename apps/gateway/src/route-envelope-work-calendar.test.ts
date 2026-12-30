import { describe, expect, it, vi } from 'vitest';
import type { Server } from 'socket.io';
import { CALENDAR_EVENTS, type RealtimeEnvelope } from '@nodus/contracts';

import type { MembershipStore } from './membership.ts';
import { PRESENCE_ROOM } from './rooms.ts';
import { routeEnvelope } from './route-envelope.ts';

/** Тесты WS-маршрутизации событий производственного календаря (#2061). */
describe('routeEnvelope — calendar.work_calendar_changed (#2061)', () => {
  it('рассылает calendar.work_calendar_changed в PRESENCE_ROOM с { year } без actorId и лишних полей', async () => {
    const emitted: { room: string | string[]; event: string; data: unknown }[] = [];
    const io = {
      to: vi.fn((room: string | string[]) => ({
        emit: vi.fn((event: string, data: unknown) => {
          emitted.push({ room, event, data });
        }),
      })),
    } as unknown as Server;

    const envelope: RealtimeEnvelope = {
      seq: 1,
      ts: '2026-12-30T10:00:00Z',
      type: CALENDAR_EVENTS.WORK_CALENDAR_CHANGED,
      actorId: 'u-actor-secret',
      originTabId: 'tab-1',
      payload: { year: 2026, actorId: 'u-secret', extra: 'ignore' },
    };

    await routeEnvelope(io, {} as MembershipStore, envelope);
    expect(emitted).toHaveLength(1);
    expect(emitted[0]!.room).toBe(PRESENCE_ROOM);
    expect(emitted[0]!.event).toBe(CALENDAR_EVENTS.WORK_CALENDAR_CHANGED);
    const out = emitted[0]!.data as RealtimeEnvelope;
    expect(out.actorId).toBeUndefined();
    expect(out.originTabId).toBeUndefined();
    expect(out.payload).toEqual({ year: 2026 });
  });
});
