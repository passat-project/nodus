import type { Server } from 'socket.io';
import type { RealtimeEnvelope } from '@nodus/contracts';

import type { MembershipStore } from './membership.ts';
import { convRoom, userRoom } from './rooms.ts';

/**
 * Рассылка `chat.conversation_deleted` (#1688):
 * - инвалидирует кэш членства;
 * - шлёт событие в `conv:<id>` и одним батчем в `user:<id>` с `.except(conv:<id>)`
 *   (без дублей открытым клиентам);
 * - выводит все сокеты из `conv:<id>` одним проходом `fetchSockets()` (без
 *   head-of-line blocking при 170–200 участниках).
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
