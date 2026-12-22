import type { Socket } from 'socket.io-client';

/** Беседы, подписанные этим клиентом (пере-join после reconnect). */
const joinedConversations = new Set<string>();
/** Счётчик хостов одной беседы (#351): беседа может быть открыта сразу в
 *  мессенджере и в карточке задачи — закрытие одного хоста не выводит другой из комнаты. */
const conversationRoomRefs = new Map<string, number>();
/** Поколение подписки per-conversation (#1711): отсекает запоздалые `ack` при быстром join/leave. */
const joinGenerations = new Map<string, number>();
/** Глобальное поколение сессии для защиты от запоздалых `ack` после `resetConversationRooms`. */
let sessionGeneration = 0;
/** Таймеры и счётчики повторов `conv:join` при `rate_limited`/`unavailable` (W1-12). */
const joinRetryTimers = new Map<string, ReturnType<typeof setTimeout>>();
const joinRetryAttempts = new Map<string, number>();

const JOIN_RETRY_BASE_MS = 250;
const JOIN_RETRY_MAX_ATTEMPTS = 5;

function bumpGeneration(conversationId: string): number {
  const next = (joinGenerations.get(conversationId) ?? 0) + 1;
  joinGenerations.set(conversationId, next);
  return next;
}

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
  sessionGeneration += 1;
  for (const timer of joinRetryTimers.values()) clearTimeout(timer);
  joinRetryTimers.clear();
  joinRetryAttempts.clear();
  joinedConversations.clear();
  conversationRoomRefs.clear();
  joinGenerations.clear();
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

/**
 * Повторный `conv:join` без изменения refcount (#1711): используется после
 * `POST /chat/conversations/:id/join`, когда хост уже смонтирован, но первый
 * `conv:join` получил `forbidden` до вступления в беседу.
 */
export function rejoinConversationRoom(
  conversationId: string,
  getSocket: () => Socket | null,
): void {
  if ((conversationRoomRefs.get(conversationId) ?? 0) <= 0) return;
  if (joinedConversations.has(conversationId)) return;
  joinedConversations.add(conversationId);
  clearJoinRetry(conversationId);
  emitConversationJoin(conversationId, getSocket);
}

/** Отписка от комнаты беседы при закрытии последнего хоста. */
export function leaveConversationRoom(
  conversationId: string,
  getSocket: () => Socket | null,
): void {
  const currentRefs = conversationRoomRefs.get(conversationId);
  if (currentRefs === undefined) return;
  const refs = currentRefs - 1;
  if (refs > 0) {
    conversationRoomRefs.set(conversationId, refs);
    return;
  }
  conversationRoomRefs.delete(conversationId);
  joinedConversations.delete(conversationId);
  bumpGeneration(conversationId);
  clearJoinRetry(conversationId);
  getSocket()?.emit('conv:leave', { conversationId });
}

/** Отправляет `conv:join` с generation-гардом и отложенным backoff-повтором (#1711, W1-12). */
function emitConversationJoin(conversationId: string, getSocket: () => Socket | null): void {
  const activeSocket = getSocket();
  // Не буферизуем `conv:join` на неподключённом сокете — `connect` сам вызовет `rejoinAllConversations`.
  if (!activeSocket || activeSocket.connected === false) return;
  const gen = bumpGeneration(conversationId);
  const sessGen = sessionGeneration;
  activeSocket.emit(
    'conv:join',
    { conversationId },
    (ack: { ok?: boolean; error?: string } | null) => {
      const sameSocket = getSocket() === activeSocket && sessGen === sessionGeneration;
      const isLatest = joinGenerations.get(conversationId) === gen;
      const stillJoined = joinedConversations.has(conversationId);

      if (!sameSocket || !isLatest || !stillJoined) {
        // Компенсирующий `conv:leave` при гонке async `conv:join` vs sync `conv:leave` (#1711):
        // сервер мог добавить комнату уже после ухода клиента — освобождаем слот `convRooms`.
        if (ack?.ok && !stillJoined) {
          activeSocket.emit('conv:leave', { conversationId });
        }
        return;
      }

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
            if (
              sessGen === sessionGeneration &&
              getSocket() === activeSocket &&
              joinGenerations.get(conversationId) === gen &&
              joinedConversations.has(conversationId)
            ) {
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
