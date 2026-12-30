import type { Server } from 'socket.io';
import type { RealtimeEnvelope } from '@nodus/contracts';

import type { MembershipStore } from './membership.ts';
import { convRoom, userRoom } from './rooms.ts';

/**
 * Маршрутизирует `chat.reaction_added` и `chat.reaction_removed` (#1845):
 * - вырезает внутреннее `messagePreview` из всех исходящих WS-пакетов;
 * - участникам в `conv:{id}` (кроме автора исходного сообщения) отправляет пакет
 *   без личного счётчика `unreadReactionsCount`;
 * - автору исходного сообщения (после проверки членства в `MembershipStore`) отправляет
 *   в `user:{authorId}` пакет с его актуальным `unreadReactionsCount`.
 */
export async function routeChatReaction(
  io: Server,
  store: MembershipStore,
  envelope: RealtimeEnvelope,
  payload: Record<string, unknown>,
  conversationId: string,
): Promise<void> {
  const cRoom = convRoom(conversationId);
  const cleanSharedPayload = { ...(envelope.payload as Record<string, unknown>) };
  delete cleanSharedPayload.messagePreview;
  delete cleanSharedPayload.unreadReactionsCount;
  const sharedEnvelope: RealtimeEnvelope = { ...envelope, payload: cleanSharedPayload };

  const authorId =
    typeof payload.messageAuthorId === 'string' && payload.messageAuthorId !== payload.userId
      ? payload.messageAuthorId
      : null;
  const authorRoom = authorId ? userRoom(authorId) : null;
  const stillAuthorMember = authorId
    ? store.isMemberForFanout
      ? await store.isMemberForFanout(authorId, conversationId)
      : await store.isMember(authorId, conversationId)
    : false;

  const convTarget = io.to(cRoom);
  // Исключаем `authorRoom` из `conv:{id}` независимо от `stillAuthorMember`:
  // действующий автор получит полный пакет ровно 1 раз в `user:{authorId}`, а уже
  // исключённый в окне гонки `revokeConvRoom` не получит событие даже через `conv:{id}`.
  const convEmitter =
    authorRoom && typeof convTarget.except === 'function'
      ? convTarget.except(authorRoom)
      : convTarget;
  convEmitter.emit(envelope.type, sharedEnvelope);

  if (authorRoom && stillAuthorMember) {
    const authorPayload = { ...(envelope.payload as Record<string, unknown>) };
    delete authorPayload.messagePreview;
    io.to(authorRoom).emit(envelope.type, { ...envelope, payload: authorPayload });
  }
}
