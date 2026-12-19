import { describe, expect, it, vi } from 'vitest';
import type { Server } from 'socket.io';
import type { RealtimeEnvelope } from '@nodus/contracts';

import type { MembershipStore } from './membership.ts';
import { routeConversationDeleted } from './route-conversation-deleted.ts';

function makeIo() {
  const emit = vi.fn();
  const exceptEmit = vi.fn();
  const except = vi.fn(() => ({ emit: exceptEmit }));
  const socketLeave = vi.fn();
  const convRooms = new Set(['conv:c1', 'conv:other']);
  const fetchSockets = vi.fn().mockResolvedValue([{ data: { convRooms }, leave: socketLeave }]);
  const to = vi.fn(() => ({ emit, except }));
  const inFn = vi.fn(() => ({ fetchSockets }));
  return {
    io: { to, in: inFn } as unknown as Server,
    to,
    emit,
    except,
    exceptEmit,
    fetchSockets,
    socketLeave,
    convRooms,
  };
}

describe('routeConversationDeleted', () => {
  const envelope = { type: 'chat.conversation_deleted' } as unknown as RealtimeEnvelope;

  it('инвалидирует кэш, шлёт в conv и уникальным user с except(conv), выводит сокеты из комнаты', async () => {
    const ctx = makeIo();
    const invalidateConversation = vi.fn();
    const store = { invalidateConversation } as unknown as MembershipStore;

    await routeConversationDeleted(ctx.io, store, envelope, 'c1', ['u1', 'u2', 'u1']);

    expect(invalidateConversation).toHaveBeenCalledWith('c1');
    expect(ctx.to).toHaveBeenCalledWith('conv:c1');
    expect(ctx.emit).toHaveBeenCalledWith('chat.conversation_deleted', envelope);
    expect(ctx.to).toHaveBeenCalledWith(['user:u1', 'user:u2']);
    expect(ctx.except).toHaveBeenCalledWith('conv:c1');
    expect(ctx.exceptEmit).toHaveBeenCalledWith('chat.conversation_deleted', envelope);
    expect(ctx.fetchSockets).toHaveBeenCalledTimes(1);
    expect(ctx.convRooms.has('conv:c1')).toBe(false);
    expect(ctx.convRooms.has('conv:other')).toBe(true);
    expect(ctx.socketLeave).toHaveBeenCalledWith('conv:c1');
  });

  it('поддерживает одного участника и отсутствие conversationId', async () => {
    const ctx = makeIo();
    const invalidateConversation = vi.fn();
    const store = { invalidateConversation } as unknown as MembershipStore;

    await routeConversationDeleted(ctx.io, store, envelope, null, ['u1']);

    expect(invalidateConversation).not.toHaveBeenCalled();
    expect(ctx.to).toHaveBeenCalledWith('user:u1');
    expect(ctx.emit).toHaveBeenCalledWith('chat.conversation_deleted', envelope);
    expect(ctx.except).not.toHaveBeenCalled();
    expect(ctx.fetchSockets).not.toHaveBeenCalled();
  });
});
