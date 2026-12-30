import { describe, expect, it, vi } from 'vitest';
import type { Server } from 'socket.io';
import type { RealtimeEnvelope } from '@nodus/contracts';

import type { MembershipStore } from './membership.js';
import { routeEnvelope } from './route-envelope.js';

const CONV = '00000000-0000-4000-8000-0000000000c1';
const USER_A = '00000000-0000-4000-8000-0000000000a1';
const USER_B = '00000000-0000-4000-8000-0000000000a2';
const MSG = '00000000-0000-4000-8000-0000000000m1';

/** Минимальный мок Socket.IO сервера для проверки комнат и исключений. */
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

function envelope(type: string, payload: Record<string, unknown>): RealtimeEnvelope {
  return { type, payload, seq: 1, ts: '2026-12-30T00:00:00.000Z' };
}

describe('routeEnvelope: реакции и якоря (#1845)', () => {
  it('вырезает messagePreview, отдаёт unreadReactionsCount только автору-участнику, а reactions_read/mentions_read — в user-комнату', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = {
      isMember: vi.fn().mockResolvedValue(true),
      memberIds: vi.fn(),
      userRef: vi.fn(),
    };
    await routeEnvelope(
      io,
      store,
      envelope('chat.reaction_added', {
        conversationId: CONV,
        messageId: MSG,
        emoji: '👍',
        userId: USER_B,
        messageAuthorId: USER_A,
        messagePreview: 'Секретный текст',
        unreadReactionsCount: 2,
      }),
    );

    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
      room: `conv:${CONV}`,
      type: 'chat.reaction_added',
      except: `user:${USER_A}`,
    });
    expect(calls[0]!.envelope.payload).not.toHaveProperty('messagePreview');
    expect(calls[0]!.envelope.payload).not.toHaveProperty('unreadReactionsCount');

    expect(calls[1]).toMatchObject({
      room: `user:${USER_A}`,
      type: 'chat.reaction_added',
    });
    expect(calls[1]!.envelope.payload).not.toHaveProperty('messagePreview');
    expect(calls[1]!.envelope.payload).toMatchObject({ unreadReactionsCount: 2 });

    // Исключённый автор сообщения не получает личное событие в user-комнату.
    calls.length = 0;
    vi.mocked(store.isMember).mockResolvedValueOnce(false);
    await routeEnvelope(
      io,
      store,
      envelope('chat.reaction_removed', {
        conversationId: CONV,
        messageId: MSG,
        emoji: '👍',
        userId: USER_B,
        messageAuthorId: USER_A,
        unreadReactionsCount: 0,
      }),
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      room: `conv:${CONV}`,
      type: 'chat.reaction_removed',
      except: `user:${USER_A}`,
    });

    // Личные события гашения реакций и упоминаний уходят строго в user-комнату.
    calls.length = 0;
    await routeEnvelope(
      io,
      store,
      envelope('chat.reactions_read', {
        conversationId: CONV,
        userId: USER_A,
        unreadReactionsCount: 0,
      }),
    );
    await routeEnvelope(
      io,
      store,
      envelope('chat.mentions_read', {
        conversationId: CONV,
        userId: USER_A,
        unreadMentionsCount: 0,
      }),
    );
    expect(calls.map((c) => [c.room, c.type])).toEqual([
      [`user:${USER_A}`, 'chat.reactions_read'],
      [`user:${USER_A}`, 'chat.mentions_read'],
    ]);
  });
});
