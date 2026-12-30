import { describe, expect, it, vi } from 'vitest';
import { KB_EVENTS, type RealtimeEnvelope } from '@nodus/contracts';

import { PRESENCE_ROOM, userRoom } from './rooms.ts';
import { routeEnvelope } from './route-envelope.ts';

/** Создаёт минимальный мок Socket.IO сервера с фиксацией всех вызовов `to(...).emit(...)`. */
function makeIoMock() {
  const emitted: { room: string | string[]; event: string; data: unknown }[] = [];
  const io = {
    to: vi.fn((room: string | string[]) => ({
      emit: vi.fn((event: string, data: unknown) => {
        emitted.push({ room, event, data });
      }),
    })),
  };
  return { io, emitted };
}

const emptyStore = {
  isMember: vi.fn(),
  memberIds: vi.fn(),
};

describe('routeKbEvent (gateway, #1709)', () => {
  it('при realtimeBroadcast=true шлёт в presence без actorId и сужает payload до безопасных ID', async () => {
    const { io, emitted } = makeIoMock();
    const incoming: RealtimeEnvelope = {
      type: KB_EVENTS.PAGE_UPDATED,
      seq: 10,
      ts: '2026-12-21T10:00:00.000Z',
      actorId: 'u-editor',
      payload: {
        spaceId: 's-1',
        pageId: 'p-1',
        projectId: 'proj-1',
        affectedPageIds: ['p-1', 'p-2'],
        affectsSubtree: true,
        fields: ['title'],
        realtimeBroadcast: true,
      },
    };

    await routeEnvelope(io as never, emptyStore as never, incoming);

    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.room).toBe(PRESENCE_ROOM);
    expect(emitted[0]?.event).toBe(KB_EVENTS.PAGE_UPDATED);
    const data = emitted[0]?.data as RealtimeEnvelope;
    expect(data.actorId).toBeUndefined();
    expect(data.payload).toEqual({
      spaceId: 's-1',
      pageId: 'p-1',
      projectId: 'proj-1',
      affectsSubtree: true,
    });
  });

  it('без явного affectsSubtree=true не вычисляет его по affectedPageIds.length (защита от оракула черновиков, #2039)', async () => {
    const { io, emitted } = makeIoMock();
    const incoming: RealtimeEnvelope = {
      type: KB_EVENTS.PAGE_UPDATED,
      seq: 13,
      ts: '2026-12-21T10:03:00.000Z',
      actorId: 'u-editor',
      payload: {
        spaceId: 's-1',
        pageId: 'p-1',
        affectedPageIds: ['p-1', 'p-hidden-draft'],
        realtimeBroadcast: true,
      },
    };

    await routeEnvelope(io as never, emptyStore as never, incoming);

    const data = emitted[0]?.data as RealtimeEnvelope;
    expect(data.payload).toEqual({ spaceId: 's-1', pageId: 'p-1' });
  });

  it('без realtimeBroadcast доставляет строго адресно в user-комнаты audience и вырезает audience', async () => {
    const { io, emitted } = makeIoMock();
    const incoming: RealtimeEnvelope = {
      type: KB_EVENTS.SPACE_ACCESS_CHANGED,
      seq: 11,
      ts: '2026-12-21T10:01:00.000Z',
      actorId: 'u-admin',
      payload: {
        spaceId: 's-secret',
        audience: ['u-1', 'u-2'],
        extraInternal: 'should-be-stripped',
      },
    };

    await routeEnvelope(io as never, emptyStore as never, incoming);

    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.room).toEqual([userRoom('u-1'), userRoom('u-2')]);
    const data = emitted[0]?.data as RealtimeEnvelope;
    expect(data.actorId).toBe('u-admin');
    expect(data.payload).toEqual({ spaceId: 's-secret' });
  });

  it('без realtimeBroadcast и с пустой audience никому ничего не отправляет (fail-closed)', async () => {
    const { io, emitted } = makeIoMock();
    const incoming: RealtimeEnvelope = {
      type: KB_EVENTS.PAGE_CREATED,
      seq: 12,
      ts: '2026-12-21T10:02:00.000Z',
      actorId: 'u-author',
      payload: { spaceId: 's-secret', pageId: 'p-draft' },
    };

    await routeEnvelope(io as never, emptyStore as never, incoming);
    expect(emitted).toHaveLength(0);
  });
});
