import type { Server, Socket } from 'socket.io';
import type { MembershipStore } from './membership.ts';

/** Комната беседы (`conv:{uuid}` в нижнем регистре). */
export function convRoom(conversationId: string): string {
  return `conv:${conversationId.toLowerCase()}`;
}

/** Персональная комната пользователя (UUID нормализуется к нижнему регистру, #1639). */
export function userRoom(userId: string): string {
  return `user:${userId.toLowerCase()}`;
}

/** Комната одиночной сессии `sid` (для точечного разрыва при logout/revokeSession, W1-04). */
export function sessionRoom(sessionId: string): string {
  return `session:${sessionId.toLowerCase()}`;
}

/** Общая комната presence-обновлений (все аутентифицированные сокеты). */
export const PRESENCE_ROOM = 'presence';

/** Потолок бесед на сокет: страница мессенджера + карточки с чатами. */
export const MAX_ROOMS_PER_SOCKET = 50;
/** Потолок одновременных in-flight `conv:join` на один сокет (защита пула PG, W1-12). */
export const MAX_INFLIGHT_JOINS_PER_SOCKET = 5;
/** Rate-limit `conv:join` на сокет: максимум запросов в скользящем окне (W1-12, ≥ MAX_ROOMS_PER_SOCKET). */
const JOIN_RATE_LIMIT = 60;
const JOIN_RATE_WINDOW_MS = 10_000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface JoinAck {
  ok: boolean;
  error?: 'bad_request' | 'forbidden' | 'room_limit' | 'rate_limited' | 'unavailable';
}

/** Безопасный вызов Socket.IO ack: защищает от TypeError при передаче не-функции (W1-12). */
function safeAck(ack: unknown, result: JoinAck): void {
  if (typeof ack === 'function') {
    (ack as (r: JoinAck) => void)(result);
  }
}

/** Комнаты, присоединённые сокетом через conv:join (typing без похода в БД). */
export function socketConvRooms(socket: Socket): Set<string> {
  const data = socket.data as { convRooms?: Set<string> };
  if (!data.convRooms) {
    data.convRooms = new Set<string>();
  }
  return data.convRooms;
}

/**
 * Протокол подписки: клиент шлёт `conv:join {conversationId}` при открытии
 * беседы и `conv:leave` при уходе. Резервирует слот до `await`, ограничивает
 * параллельность и частоту запросов на сокет (W1-12).
 */
export function registerRoomHandlers(socket: Socket, store: MembershipStore): void {
  const inFlight = new Set<string>();
  const leftDuringJoin = new Set<string>();
  const joinTimestamps: number[] = [];

  socket.on('conv:join', async (payload: unknown, ack?: unknown) => {
    const conversationId = readConversationId(payload);
    if (!conversationId) {
      safeAck(ack, { ok: false, error: 'bad_request' });
      return;
    }
    const room = convRoom(conversationId);
    const rooms = socketConvRooms(socket);
    if (rooms.has(room)) {
      safeAck(ack, { ok: true });
      return;
    }
    if (inFlight.has(room)) {
      safeAck(ack, { ok: false, error: 'unavailable' });
      return;
    }
    if (rooms.size + inFlight.size >= MAX_ROOMS_PER_SOCKET) {
      safeAck(ack, { ok: false, error: 'room_limit' });
      return;
    }
    const now = Date.now();
    while (joinTimestamps.length > 0 && now - joinTimestamps[0]! >= JOIN_RATE_WINDOW_MS) {
      joinTimestamps.shift();
    }
    if (
      joinTimestamps.length >= JOIN_RATE_LIMIT ||
      inFlight.size >= MAX_INFLIGHT_JOINS_PER_SOCKET
    ) {
      safeAck(ack, { ok: false, error: 'rate_limited' });
      return;
    }

    joinTimestamps.push(now);
    inFlight.add(room);
    leftDuringJoin.delete(room);
    try {
      const member = await store.isMember(socket.data.userId as string, conversationId);
      if (!member) {
        safeAck(ack, { ok: false, error: 'forbidden' });
        return;
      }
      if (socket.disconnected || leftDuringJoin.has(room)) {
        safeAck(ack, { ok: false, error: 'unavailable' });
        return;
      }
      await socket.join(room);
      rooms.add(room);
      // Гонка с уходом клиента во время join (#1711): отдаём `unavailable`, не `forbidden`.
      if (socket.disconnected || leftDuringJoin.has(room)) {
        rooms.delete(room);
        await socket.leave(room);
        safeAck(ack, { ok: false, error: 'unavailable' });
        return;
      }
      // Гонка с ревокацией (#252): исключение могло закоммититься между проверкой и join.
      if (!(await store.isMember(socket.data.userId as string, conversationId))) {
        rooms.delete(room);
        await socket.leave(room);
        safeAck(ack, { ok: false, error: 'forbidden' });
        return;
      }
      safeAck(ack, { ok: true });
    } catch {
      safeAck(ack, { ok: false, error: 'unavailable' });
    } finally {
      inFlight.delete(room);
      leftDuringJoin.delete(room);
    }
  });

  socket.on('conv:leave', (payload: unknown) => {
    const conversationId = readConversationId(payload);
    if (!conversationId) {
      return;
    }
    const room = convRoom(conversationId);
    if (inFlight.has(room)) {
      leftDuringJoin.add(room);
    }
    socketConvRooms(socket).delete(room);
    void socket.leave(room);
  });
}

/**
 * Ревокация комнаты беседы у исключённого (security-гейт #252).
 */
export async function revokeConvRoom(
  io: Server,
  userId: string,
  conversationId: string,
): Promise<void> {
  const room = convRoom(conversationId);
  for (const socket of await io.in(userRoom(userId)).fetchSockets()) {
    (socket.data as { convRooms?: Set<string> }).convRooms?.delete(room);
    socket.leave(room);
  }
}

function readConversationId(payload: unknown): string | null {
  if (typeof payload !== 'object' || payload === null) {
    return null;
  }
  const value = (payload as { conversationId?: unknown }).conversationId;
  return typeof value === 'string' && UUID_RE.test(value) ? value.toLowerCase() : null;
}
