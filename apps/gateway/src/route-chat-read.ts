import type { Server } from 'socket.io';
import type { RealtimeEnvelope } from '@nodus/contracts';

import { convRoom, userRoom } from './rooms.ts';

/**
 * Маршрутизирует `chat.message_read`:
 * - участникам в открытой беседе `conv:{id}` (кроме самого читателя) уходит пакет без личных `unreadCount`/`unread`;
 * - при наличии `notifyAuthorId` (первое чужое прочтение последнего сообщения, #1880) тот же общий пакет
 *   доставляется в `user:{notifyAuthorId}` с `.except(conv:{id})`, чтобы двойная галочка в списке чатов
 *   обновлялась без шторма даже после выхода из беседы;
 * - самому читателю в `user:{reader}` уходит полный пакет с его личным `unreadCount`/`unread`.
 */
export function routeChatMessageRead(
  io: Server,
  envelope: RealtimeEnvelope,
  payload: Record<string, unknown>,
  conversationId: string | null,
): void {
  const readerRoom = typeof payload.userId === 'string' ? userRoom(payload.userId) : null;
  const notifyAuthorRoom =
    typeof payload.notifyAuthorId === 'string' && payload.notifyAuthorId !== payload.userId
      ? userRoom(payload.notifyAuthorId)
      : null;

  if (conversationId) {
    // #771: unreadCount — личный остаток читателя, другим участникам он не
    // нужен (галочки читают upToSeq); комнату читателя исключаем через except,
    // чтобы он получил событие ровно один раз — из user-комнаты с unreadCount.
    // Берём уже очищенный `envelope.payload` (без служебного `notifyAuthorId`, #1880).
    const sharedPayload = { ...(envelope.payload as Record<string, unknown>) };
    delete sharedPayload.unreadCount;
    delete sharedPayload.unread;
    const cRoom = convRoom(conversationId);
    const sharedEnvelope: RealtimeEnvelope = { ...envelope, payload: sharedPayload };
    const target = readerRoom ? io.to(cRoom).except(readerRoom) : io.to(cRoom);
    target.emit(envelope.type, sharedEnvelope);

    if (notifyAuthorRoom && notifyAuthorRoom !== readerRoom) {
      const authorTarget = io.to(notifyAuthorRoom);
      const emitter =
        typeof authorTarget.except === 'function' ? authorTarget.except(cRoom) : authorTarget;
      emitter.emit(envelope.type, sharedEnvelope);
    }
  }

  if (readerRoom) {
    io.to(readerRoom).emit(envelope.type, envelope);
  }
}
