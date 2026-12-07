import { describe, expect, it, vi } from 'vitest';
import type { Server } from 'socket.io';
import type { RealtimeEnvelope } from '@nodus/contracts';

import { routeEnvelope } from './route-envelope.js';
import type { MembershipStore } from './membership.js';

const CONV = '00000000-0000-4000-8000-0000000000c1';
const USER_A = '00000000-0000-4000-8000-0000000000a1';

/** Имитация `io.to(room)[.except(excluded)].emit(...)` для проверки маршрутизации. */
function fakeIo() {
  const calls: { room: string; except?: string; type: string; envelope: RealtimeEnvelope }[] = [];
  const io = {
    to(room: string) {
      return {
        except(excluded: string) {
          return {
            emit(type: string, envelope: RealtimeEnvelope) {
              calls.push({ room, except: excluded, type, envelope });
            },
          };
        },
        emit(type: string, envelope: RealtimeEnvelope) {
          calls.push({ room, type, envelope });
        },
      };
    },
  } as unknown as Server;
  return { io, calls };
}

function envelope(type: string, payload: Record<string, unknown>): RealtimeEnvelope {
  return { type, payload, seq: 1, ts: '2026-09-25T00:00:00.000Z' };
}

describe('routeEnvelope: личные статусы чтения и прослушивания (#771, #1172)', () => {
  it('message_read: комната беседы без unreadCount (кроме читателя) + user-комната читателя с остатком', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    const payload = { conversationId: CONV, userId: USER_A, upToSeq: 4, unreadCount: 3 };
    await routeEnvelope(io, store, envelope('chat.message_read', payload));
    expect(calls.map((c) => c.room)).toEqual([`conv:${CONV}`, `user:${USER_A}`]);
    expect(calls[0]!.except).toBe(`user:${USER_A}`);
    expect(calls[0]!.envelope.payload).not.toHaveProperty('unreadCount');
    expect(calls[1]!.envelope.payload).toMatchObject({ upToSeq: 4, unreadCount: 3 });
  });

  it('voice_listened: только user-комната прослушавшего (личное состояние)', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    await routeEnvelope(
      io,
      store,
      envelope('chat.voice_listened', {
        conversationId: CONV,
        messageId: '00000000-0000-4000-8000-000000000099',
        userId: USER_A,
      }),
    );
    expect(calls.map((c) => c.room)).toEqual([`user:${USER_A}`]);
  });
});
