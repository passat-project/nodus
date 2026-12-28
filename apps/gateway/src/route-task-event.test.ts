import { describe, expect, it, vi } from 'vitest';
import type { Server } from 'socket.io';
import type { RealtimeEnvelope } from '@nodus/contracts';

import { routeEnvelope } from './route-envelope.js';
import type { MembershipStore } from './membership.js';

const USER_A = '00000000-0000-4000-8000-0000000000a1';
const USER_B = '00000000-0000-4000-8000-0000000000a2';

/** Создаёт мок Socket.IO для фиксации WS-отправок по комнатам. */
function fakeIo() {
  const calls: { room: string; type: string; envelope: RealtimeEnvelope }[] = [];
  const io = {
    to(target: string | string[]) {
      const rooms = Array.isArray(target) ? target : [target];
      return {
        emit(type: string, envelope: RealtimeEnvelope) {
          for (const room of rooms) calls.push({ room, type, envelope });
        },
      };
    },
  } as unknown as Server;
  return { io, calls };
}

/** Unit-тесты WS-маршрутизации `routeTaskEvent` для закрытых проектов (#1794). */
describe('routeTaskEvent: маскировка nodeId/previousNodeId в WS (#1794)', () => {
  it('вырезает nodeId и previousNodeId из WS-пакетов task.updated, task.created и task.deleted', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    await routeEnvelope(io, store, {
      type: 'task.updated',
      payload: {
        taskId: 't-1',
        fields: ['title', 'nodeId'],
        nodeId: 'n-secret-2',
        previousNodeId: 'n-secret-1',
        audience: [USER_A, USER_B],
      },
      seq: 1,
      ts: '2026-12-23T12:00:00.000Z',
    });
    await routeEnvelope(io, store, {
      type: 'task.created',
      payload: { taskId: 't-2', nodeId: 'n-secret-2', audience: [USER_A] },
      seq: 2,
      ts: '2026-12-23T12:00:01.000Z',
    });
    await routeEnvelope(io, store, {
      type: 'task.deleted',
      payload: { taskId: 't-3', nodeId: 'n-secret-2', audience: [USER_A] },
      seq: 3,
      ts: '2026-12-23T12:00:02.000Z',
    });

    expect(calls).toHaveLength(4);
    for (const call of calls.slice(0, 2)) {
      expect(call.envelope.payload).toEqual({ taskId: 't-1', fields: ['title', 'nodeId'] });
      expect(call.envelope.payload).not.toHaveProperty('nodeId');
      expect(call.envelope.payload).not.toHaveProperty('previousNodeId');
    }
    expect(calls[2]!.envelope.payload).toEqual({ taskId: 't-2' });
    expect(calls[2]!.envelope.payload).not.toHaveProperty('nodeId');
    expect(calls[3]!.envelope.payload).toEqual({ taskId: 't-3' });
    expect(calls[3]!.envelope.payload).not.toHaveProperty('nodeId');
  });

  it('при task.timer_stopped { hidden: true } вырезает taskId, number и верхнеуровневый actorId', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    await routeEnvelope(io, store, {
      type: 'task.timer_stopped',
      actorId: USER_B,
      payload: {
        taskId: 't-secret',
        number: 77,
        hidden: true,
        audience: [USER_A],
      },
      seq: 4,
      ts: '2026-12-24T12:00:00.000Z',
    });

    expect(calls).toHaveLength(1);
    const sent = calls[0]!.envelope;
    expect(sent.actorId).toBeUndefined();
    expect(sent.payload).toEqual({ hidden: true });
    expect(sent.payload).not.toHaveProperty('taskId');
    expect(sent.payload).not.toHaveProperty('number');
  });

  it('при task.relation_changed вырезает relatedTaskId, relatedTaskNumber, action и kind (#1965)', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    await routeEnvelope(io, store, {
      type: 'task.relation_changed',
      actorId: USER_B,
      payload: {
        taskId: 't-open',
        number: 12,
        action: 'added',
        kind: 'relates',
        direction: 'out',
        relatedTaskId: 't-secret',
        relatedTaskNumber: 99,
        audience: [USER_A],
      },
      seq: 5,
      ts: '2026-12-28T12:00:00.000Z',
    });

    expect(calls).toHaveLength(1);
    const payload = calls[0]!.envelope.payload as Record<string, unknown>;
    expect(payload).toEqual({ taskId: 't-open', number: 12 });
    expect(payload).not.toHaveProperty('relatedTaskId');
    expect(payload).not.toHaveProperty('relatedTaskNumber');
    expect(payload).not.toHaveProperty('action');
    expect(payload).not.toHaveProperty('kind');
    expect(payload).not.toHaveProperty('direction');
  });
});
