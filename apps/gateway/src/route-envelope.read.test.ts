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
    to(target: string | string[]) {
      const rooms = Array.isArray(target) ? target : [target];
      return {
        except(excluded: string) {
          return {
            emit(type: string, envelope: RealtimeEnvelope) {
              for (const room of rooms) calls.push({ room, except: excluded, type, envelope });
            },
          };
        },
        emit(type: string, envelope: RealtimeEnvelope) {
          for (const room of rooms) calls.push({ room, type, envelope });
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
  it('message_read: комната беседы без unreadCount и unread (кроме читателя) + user-комната читателя с остатком', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    const unread = { urgent: 0, important: 1, normal: 2, quiet: 0 };
    const payload = { conversationId: CONV, userId: USER_A, upToSeq: 4, unreadCount: 3, unread };
    await routeEnvelope(io, store, envelope('chat.message_read', payload));
    expect(calls.map((c) => c.room)).toEqual([`conv:${CONV}`, `user:${USER_A}`]);
    expect(calls[0]!.except).toBe(`user:${USER_A}`);
    expect(calls[0]!.envelope.payload).not.toHaveProperty('unreadCount');
    expect(calls[0]!.envelope.payload).not.toHaveProperty('unread');
    expect(calls[1]!.envelope.payload).toMatchObject({ upToSeq: 4, unreadCount: 3, unread });
  });

  it('message_read (#1880): доставляет квитанцию автору последнего сообщения в user-комнату вне conv и вырезает notifyAuthorId', async () => {
    const { io, calls } = fakeIo();
    const isMemberForFanout = vi.fn().mockResolvedValue(true);
    const store: MembershipStore = {
      isMember: vi.fn(),
      isMemberForFanout,
      memberIds: vi.fn(),
      userRef: vi.fn(),
    };
    const AUTHOR = '00000000-0000-4000-8000-0000000000a2';
    const unread = { urgent: 0, important: 0, normal: 0, quiet: 0 };
    const payload = {
      conversationId: CONV,
      userId: USER_A,
      upToSeq: 4,
      unreadCount: 0,
      unread,
      notifyAuthorId: AUTHOR,
    };
    await routeEnvelope(io, store, envelope('chat.message_read', payload));

    expect(isMemberForFanout).toHaveBeenCalledWith(AUTHOR, CONV);
    expect(calls.map((c) => [c.room, c.except])).toEqual([
      [`conv:${CONV}`, `user:${USER_A}`],
      [`user:${AUTHOR}`, `conv:${CONV}`],
      [`user:${USER_A}`, undefined],
    ]);
    for (const call of calls) {
      expect(call.envelope.payload).not.toHaveProperty('notifyAuthorId');
    }
    expect(calls[1]!.envelope.payload).not.toHaveProperty('unreadCount');
    expect(calls[1]!.envelope.payload).not.toHaveProperty('unread');
    expect(calls[2]!.envelope.payload).toMatchObject({ upToSeq: 4, unreadCount: 0, unread });
    // Не дублируем автору, если читатель и автор совпали (защита от невалидного события).
    calls.length = 0;
    await routeEnvelope(
      io,
      store,
      envelope('chat.message_read', { ...payload, notifyAuthorId: USER_A }),
    );
    expect(calls.map((c) => c.room)).toEqual([`conv:${CONV}`, `user:${USER_A}`]);
    expect(store.memberIds).not.toHaveBeenCalled();
  });

  it('message_read (#1880): не отправляет в user:{notifyAuthorId}, если автор уже исключён или беседа удалена (TOCTOU/PEL)', async () => {
    const { io, calls } = fakeIo();
    const isMember = vi.fn().mockResolvedValue(false);
    const store: MembershipStore = { isMember, memberIds: vi.fn(), userRef: vi.fn() };
    const AUTHOR = '00000000-0000-4000-8000-0000000000a2';
    await routeEnvelope(
      io,
      store,
      envelope('chat.message_read', {
        conversationId: CONV,
        userId: USER_A,
        upToSeq: 4,
        notifyAuthorId: AUTHOR,
      }),
    );

    expect(isMember).toHaveBeenCalledWith(AUTHOR, CONV);
    expect(calls.map((c) => c.room)).toEqual([`conv:${CONV}`, `user:${USER_A}`]);
  });

  it('chat.project_activity (#456): только user-комнаты audience и без служебного поля audience в payload', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    const USER_B = '00000000-0000-4000-8000-0000000000a2';
    const PROJECT = '00000000-0000-4000-8000-0000000000p1';
    await routeEnvelope(
      io,
      store,
      envelope('chat.project_activity', {
        projectId: PROJECT,
        conversationId: CONV,
        audience: [USER_A, USER_B],
      }),
    );
    expect(calls.map((c) => c.room)).toEqual([`user:${USER_A}`, `user:${USER_B}`]);
    expect(calls[0]!.envelope.payload).toEqual({ projectId: PROJECT, conversationId: CONV });
    expect(calls[0]!.envelope.payload).not.toHaveProperty('audience');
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
