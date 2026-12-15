import type { Server } from 'socket.io';
import { CHAT_EVENTS, DIRECTORY_BROADCAST_EVENTS, type RealtimeEnvelope } from '@nodus/contracts';

/** Каталог сотрудников/отделов/должностей (#1589): broadcast-инвалидация списка сотрудников в presence. */
export const DIRECTORY_BROADCAST = new Set<string>(DIRECTORY_BROADCAST_EVENTS);

/** Установка/снятие пака «себе» (#318): меняется только набор владельца. */
const STICKER_INSTALL_EVENTS = new Set<string>([
  CHAT_EVENTS.STICKER_PACK_INSTALLED,
  CHAT_EVENTS.STICKER_PACK_UNINSTALLED,
]);

/** Обезличенный сигнал инвалидации для PRESENCE_ROOM: убирает `actorId` и личные поля payload. */
export function toAnonymizedDirectoryBroadcast(envelope: RealtimeEnvelope): RealtimeEnvelope {
  const anon: RealtimeEnvelope = { ...envelope, payload: {} };
  delete (anon as Partial<RealtimeEnvelope>).actorId;
  return anon;
}

/**
 * Маршрутизирует события наборов стикеров по личным, корпоративным и кастомным аудиториям.
 */
export function routeStickerEvent(
  io: Server,
  envelope: RealtimeEnvelope,
  payload: Record<string, unknown>,
  presenceRoom: string,
  userRoom: (userId: string) => string,
  emitToUsers: (io: Server, envelope: RealtimeEnvelope, userIds: string[]) => void,
): void {
  if (STICKER_INSTALL_EVENTS.has(envelope.type)) {
    if (typeof payload.userId === 'string') {
      io.to(userRoom(payload.userId)).emit(envelope.type, envelope);
    }
    return;
  }
  if (payload.scope === 'corporate') {
    io.to(presenceRoom).emit(envelope.type, envelope);
    return;
  }
  // Личный пак: только видящие его; без scope/audience (старый формат) — никому.
  const audience = Array.isArray(payload.audience)
    ? payload.audience.filter((id): id is string => typeof id === 'string')
    : [];
  emitToUsers(io, envelope, audience);
}
