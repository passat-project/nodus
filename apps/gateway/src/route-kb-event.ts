import type { Server } from 'socket.io';
import { KB_EVENTS, type RealtimeEnvelope } from '@nodus/contracts';

import { PRESENCE_ROOM } from './rooms.ts';
import { emitToUserRooms } from './route-task-event.ts';

/** Разрешённый набор доменных событий Базы знаний для realtime-доставки (#1709). */
const KB_EVENTS_SET = new Set<string>(Object.values(KB_EVENTS));

/**
 * Маршрутизирует события модуля «База знаний» (`kb.*`) без утечки доменных данных:
 * - сужает payload до безопасных полей `{ spaceId?, pageId?, projectId?, affectsSubtree? }`
 *   (флаг `affectsSubtree: true` берётся строго из явного признака смены заголовка/статуса
 *   без оглядки на `affectedPageIds.length`, исключая оракул скрытых черновиков, #2039);
 * - при `realtimeBroadcast: true` обезличивает envelope (удаляет `actorId`) и шлёт в `presence`;
 * - иначе доставляет строго адресно в `user:{id}` из `payload.audience` (fail-closed).
 */
export function routeKbEvent(
  io: Server,
  envelope: RealtimeEnvelope,
  payload: Record<string, unknown>,
  memberIdsOf: (value: unknown) => string[],
): boolean {
  if (!KB_EVENTS_SET.has(envelope.type)) return false;

  const safePayload: Record<string, unknown> = {};
  if (typeof payload.spaceId === 'string') safePayload.spaceId = payload.spaceId;
  if (typeof payload.pageId === 'string') safePayload.pageId = payload.pageId;
  if (typeof payload.projectId === 'string') safePayload.projectId = payload.projectId;
  if (payload.affectsSubtree === true) safePayload.affectsSubtree = true;

  const safeEnvelope: RealtimeEnvelope = { ...envelope, payload: safePayload };
  if (payload.realtimeBroadcast === true) {
    const anonEnvelope: RealtimeEnvelope = { ...safeEnvelope };
    delete (anonEnvelope as Partial<RealtimeEnvelope>).actorId;
    delete (anonEnvelope as Partial<RealtimeEnvelope>).originTabId;
    io.to(PRESENCE_ROOM).emit(envelope.type, anonEnvelope);
  } else {
    emitToUserRooms(io, safeEnvelope, memberIdsOf(payload.audience));
  }
  return true;
}
