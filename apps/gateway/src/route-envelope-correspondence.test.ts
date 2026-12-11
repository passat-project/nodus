import { describe, expect, it, vi } from 'vitest';
import type { Server } from 'socket.io';
import type { RealtimeEnvelope } from '@nodus/contracts';

import type { MembershipStore } from './membership.ts';
import { routeEnvelope } from './route-envelope.ts';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const LETTER_ID = '33333333-3333-4333-8333-333333333333';

function fakeIo() {
  const calls: { room: string; type: string; envelope: RealtimeEnvelope }[] = [];
  const io = {
    to: (target: string | string[]) => {
      const rooms = Array.isArray(target) ? target : [target];
      return {
        emit: (type: string, env: RealtimeEnvelope) => {
          for (const room of rooms) calls.push({ room, type, envelope: env });
        },
      };
    },
  } as unknown as Server;
  return { io, calls };
}

const env = (type: string, payload: Record<string, unknown>): RealtimeEnvelope => ({
  type,
  payload,
  seq: 1,
  ts: '2026-12-01T00:00:00.000Z',
});

const emptyStore: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };

describe('routeEnvelope: correspondence.* (#465)', () => {
  it('realtimeBroadcast=true отправляет в PRESENCE_ROOM и сужает payload строго до letterId (без утечки projectId/changes)', async () => {
    const { io, calls } = fakeIo();
    await routeEnvelope(
      io,
      emptyStore,
      env('correspondence.letter_registered', {
        letterId: LETTER_ID,
        regNumber: 'Вх-1/2026',
        projectId: '44444444-4444-4444-8444-444444444444',
        replyToLetterId: '55555555-5555-4555-8555-555555555555',
        changes: [{ field: 'projectId', from: null, to: '44444444-4444-4444-8444-444444444444' }],
        realtimeBroadcast: true,
      }),
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]!.room).toBe('presence');
    // Доменные поля вырезаны; служебный флаг broadcast: true сообщает клиенту не штормить counters (PERF-13).
    expect(calls[0]!.envelope.payload).toEqual({ letterId: LETTER_ID, broadcast: true });
  });

  it('конфиденциальные письма и смена держателей идут строго адресно по audience без утечки', async () => {
    const { io, calls } = fakeIo();
    await routeEnvelope(
      io,
      emptyStore,
      env('correspondence.letter_holders_changed', {
        letterId: LETTER_ID,
        audience: [USER_A, USER_B],
      }),
    );
    expect(calls.map((c) => c.room)).toEqual([`user:${USER_A}`, `user:${USER_B}`]);
    for (const call of calls) {
      expect(call.envelope.payload).toEqual({ letterId: LETTER_ID });
    }
  });

  it('доменный broadcast=true в letter_press_started НЕ вызывает широковещательную рассылку в presence', async () => {
    const { io, calls } = fakeIo();
    await routeEnvelope(
      io,
      emptyStore,
      env('correspondence.letter_press_started', {
        letterId: LETTER_ID,
        broadcast: true,
        audience: [USER_A],
        participantIds: [USER_A, USER_B],
      }),
    );
    expect(calls.map((c) => c.room)).toEqual([`user:${USER_A}`]);
    expect(calls[0]!.envelope.payload).not.toHaveProperty('audience');
    expect(calls[0]!.envelope.payload).not.toHaveProperty('participantIds');
  });
});
