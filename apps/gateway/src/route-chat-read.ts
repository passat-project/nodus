import type { Server } from 'socket.io';
import type { RealtimeEnvelope } from '@nodus/contracts';

import type { MembershipStore } from './membership.ts';
import { convRoom, userRoom } from './rooms.ts';

/**
 * Маршрутизирует `chat.message_read`:
 * - участникам в открытой беседе `conv:{id}` (кроме самого читателя) уходит пакет без личных `unreadCount`/`unread`;
 * - при наличии `notifyAuthorId` (первое чужое прочтение последнего сообщения, #1880) актуальное членство автора
 *   перепроверяется в `MembershipStore` (защита от TOCTOU и PEL-ретраев после исключения или удаления беседы),
 *   после чего общий пакет доставляется в `user:{notifyAuthorId}` с `.except(conv:{id})`;
 * - самому читателю в `user:{reader}` уходит полный пакет с его личным `unreadCount`/`unread`.
 */
export async function routeChatMessageRead(
  io: Server,
  store: MembershipStore,
  envelope: RealtimeEnvelope,
  payload: Record<string, unknown>,
  conversationId: string | null,
): Promise<void> {
  const readerRoom = typeof payload.userId === 'string' ? userRoom(payload.userId) : null;
  const notifyAuthorId =
    typeof payload.notifyAuthorId === 'string' && payload.notifyAuthorId !== payload.userId
      ? payload.notifyAuthorId
      : null;

  if (conversationId) {
    // #771: unreadCount — личный остаток читателя, другим участникам он не
    // нужен (галочки читают upToSeq); комнату читателя исключаем через except,
    // чтобы он получил событие ровно один раз — из user-комнаты с unreadCount.
    // Берём уже очищенный `envelope.payload` (без служебного `notifyAuthorId`, #1880).
    const sharedPayload = { ...(envelope.payload as Record<string, unknown>) };
    delete sharedPayload.unreadCount;
    delete sharedPayload.unread;
    delete sharedPayload.unreadMentionsCount;
    const cRoom = convRoom(conversationId);
    const sharedEnvelope: RealtimeEnvelope = { ...envelope, payload: sharedPayload };
    const target = readerRoom ? io.to(cRoom).except(readerRoom) : io.to(cRoom);
    target.emit(envelope.type, sharedEnvelope);

    if (notifyAuthorId) {
      // Перепроверяем членство автора через fanout-пул (не трогаем `joinPool`
      // клиентских `conv:join`, W1-12): исключённый участник и удалённая беседа
      // не получат событие при гонке коммитов или ретрае PEL.
      const stillMember = store.isMemberForFanout
        ? await store.isMemberForFanout(notifyAuthorId, conversationId)
        : await store.isMember(notifyAuthorId, conversationId);
      if (stillMember) {
        const authorTarget = io.to(userRoom(notifyAuthorId));
        const emitter =
          typeof authorTarget.except === 'function' ? authorTarget.except(cRoom) : authorTarget;
        emitter.emit(envelope.type, sharedEnvelope);
      }
    }
  }

  if (readerRoom) {
    io.to(readerRoom).emit(envelope.type, envelope);
  }
}
