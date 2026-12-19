import type { Server } from 'socket.io';
import type { RealtimeEnvelope } from '@nodus/contracts';

import type { MembershipStore } from './membership.ts';
import { convRoom, revokeConvRoom, userRoom } from './rooms.ts';

/**
 * Рассылка `chat.conversation_deleted` (#1688): инвалидирует кэш, оповещает
 * `conv:<id>` и одним батчем `user:<id>` с `.except(conv:<id>)`, выводит все
 * сокеты из комнаты одним проходом `fetchSockets()`.
 */
export async function routeConversationDeleted(
  io: Server,
  store: MembershipStore,
  envelope: RealtimeEnvelope,
  conversationId: string | null,
  members: readonly string[],
): Promise<void> {
  const uniqueMembers = [...new Set(members)];
  const cRoom = conversationId ? convRoom(conversationId) : null;
  if (conversationId && cRoom) {
    store.invalidateConversation?.(conversationId);
    io.to(cRoom).emit(envelope.type, envelope);
  }
  const rooms = uniqueMembers.map(userRoom);
  if (rooms.length > 0) {
    const target = io.to(rooms.length === 1 ? rooms[0]! : rooms);
    const emitter = cRoom && typeof target.except === 'function' ? target.except(cRoom) : target;
    emitter.emit(envelope.type, envelope);
  }
  if (cRoom) {
    const sockets = await io.in(cRoom).fetchSockets();
    for (const socket of sockets) {
      (socket.data as { convRooms?: Set<string> }).convRooms?.delete(cRoom);
      socket.leave(cRoom);
    }
  }
}

/** Рассылка `chat.member_removed` (#186, #1687): исключённый/вышедший теряет беседу и комнату. */
export async function routeMemberRemoved(
  io: Server,
  store: MembershipStore,
  envelope: RealtimeEnvelope,
  conversationId: string | null,
  userId: unknown,
): Promise<void> {
  if (conversationId) {
    store.invalidateConversation?.(conversationId);
    io.to(convRoom(conversationId)).emit(envelope.type, envelope);
  }
  if (typeof userId === 'string') {
    io.to(userRoom(userId)).emit(envelope.type, envelope);
    if (conversationId) await revokeConvRoom(io, userId, conversationId);
  }
}
