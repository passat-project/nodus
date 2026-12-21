import type { Socket } from 'socket.io-client';

/** Беседы, подписанные этим клиентом (пере-join после reconnect). */
const joinedConversations = new Set<string>();
/** Счётчик хостов одной беседы (#351): беседа может быть открыта сразу в
 *  мессенджере и в карточке задачи — закрытие одного хоста не выводит другой из комнаты. */
const conversationRoomRefs = new Map<string, number>();
/** Таймеры и счётчики повторов `conv:join` при `rate_limited`/`unavailable` (W1-12). */
const joinRetryTimers = new Map<string, ReturnType<typeof setTimeout>>();
const joinRetryAttempts = new Map<string, number>();

const JOIN_RETRY_BASE_MS = 250;
const JOIN_RETRY_MAX_ATTEMPTS = 5;

function clearJoinRetry(conversationId: string): void {
  const timer = joinRetryTimers.get(conversationId);
  if (timer !== undefined) clearTimeout(timer);
  joinRetryTimers.delete(conversationId);
  joinRetryAttempts.delete(conversationId);
}

/** Возвращает текущий набор подписанных бесед для инвалидации после reconnect/online. */
export function getJoinedConversations(): ReadonlySet<string> {
  return joinedConversations;
}

/** Очищает все подписки и таймеры повтора `conv:join` при разрыве сессии. */
export function resetConversationRooms(): void {
  for (const timer of joinRetryTimers.values()) clearTimeout(timer);
  joinRetryTimers.clear();
  joinRetryAttempts.clear();
  joinedConversations.clear();
  conversationRoomRefs.clear();
}

/** Повторно отправляет `conv:join` по всем активным беседам после `connect`. */
export function rejoinAllConversations(getSocket: () => Socket | null): void {
  for (const conversationId of joinedConversations) {
    clearJoinRetry(conversationId);
    emitConversationJoin(conversationId, getSocket);
  }
}

/** Подписка на комнату беседы (членство проверяет gateway). */
export function joinConversationRoom(conversationId: string, getSocket: () => Socket | null): void {
  conversationRoomRefs.set(conversationId, (conversationRoomRefs.get(conversationId) ?? 0) + 1);
  if (joinedConversations.has(conversationId)) return;
  joinedConversations.add(conversationId);
  emitConversationJoin(conversationId, getSocket);
}

/** Отписка от комнаты беседы при закрытии последнего хоста. */
export function leaveConversationRoom(
  conversationId: string,
  getSocket: () => Socket | null,
): void {
  const refs = (conversationRoomRefs.get(conversationId) ?? 1) - 1;
  if (refs > 0) {
    conversationRoomRefs.set(conversationId, refs);
    return;
  }
  conversationRoomRefs.delete(conversationId);
  joinedConversations.delete(conversationId);
  clearJoinRetry(conversationId);
  getSocket()?.emit('conv:leave', { conversationId });
}

/** Отправляет `conv:join` с отложенным backoff-повтором при `rate_limited`/`unavailable`. */
function emitConversationJoin(conversationId: string, getSocket: () => Socket | null): void {
  const activeSocket = getSocket();
  if (!activeSocket) return;
  activeSocket.emit(
    'conv:join',
    { conversationId },
    (ack: { ok?: boolean; error?: string } | null) => {
      if (getSocket() !== activeSocket || !joinedConversations.has(conversationId)) return;
      if (ack?.ok) {
        clearJoinRetry(conversationId);
        return;
      }
      if (ack?.error === 'unavailable' || ack?.error === 'rate_limited') {
        const attempt = joinRetryAttempts.get(conversationId) ?? 0;
        if (attempt < JOIN_RETRY_MAX_ATTEMPTS && !joinRetryTimers.has(conversationId)) {
          joinRetryAttempts.set(conversationId, attempt + 1);
          const delay = Math.round(
            JOIN_RETRY_BASE_MS * 2 ** attempt * (0.75 + Math.random() * 0.5),
          );
          const timer = setTimeout(() => {
            joinRetryTimers.delete(conversationId);
            if (getSocket() === activeSocket && joinedConversations.has(conversationId)) {
              emitConversationJoin(conversationId, getSocket);
            }
          }, delay);
          joinRetryTimers.set(conversationId, timer);
        }
        return;
      }
      clearJoinRetry(conversationId);
      joinedConversations.delete(conversationId);
    },
  );
}
