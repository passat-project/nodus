import type { Server } from 'socket.io';
import { RESOURCE_EVENTS, type RealtimeEnvelope } from '@nodus/contracts';

import { PRESENCE_ROOM } from './rooms.ts';

/**
 * Маршрутизация доменных событий подсистемы ресурсов (`resource.*`, #470):
 * пересобирает payload по строгому белому списку (исключая `hideDetails`,
 * `title`, `reason`, `holderUserId` и прочие поля), обезличивает `actorId`
 * и рассылает в `PRESENCE_ROOM` для live-инвалидации кэша.
 */
export function routeResourceEvent(
  io: Server,
  envelope: RealtimeEnvelope,
  payload: Record<string, unknown>,
): void {
  const safePayload = buildSafeResourcePayload(envelope.type, payload);
  if (!safePayload) return;
  const anonEnvelope: RealtimeEnvelope = { ...envelope, payload: safePayload };
  delete (anonEnvelope as Partial<RealtimeEnvelope>).actorId;
  io.to(PRESENCE_ROOM).emit(envelope.type, anonEnvelope);
}

/**
 * Пересборка payload событий ресурсов по строгому белому списку (#470):
 * - `resource.type_changed` → `{ typeId, change }`
 * - `resource.changed` → `{ resourceId, typeId, change }`
 * - `resource.booking_*` → `{ bookingId, resourceId, typeId }`
 */
function buildSafeResourcePayload(
  type: string,
  payload: Record<string, unknown>,
): Record<string, unknown> | null {
  if (type === RESOURCE_EVENTS.TYPE_CHANGED) {
    if (typeof payload.typeId !== 'string') return null;
    return typeof payload.change === 'string'
      ? { typeId: payload.typeId, change: payload.change }
      : { typeId: payload.typeId };
  }
  if (type === RESOURCE_EVENTS.CHANGED) {
    if (typeof payload.resourceId !== 'string' || typeof payload.typeId !== 'string') return null;
    return typeof payload.change === 'string'
      ? { resourceId: payload.resourceId, typeId: payload.typeId, change: payload.change }
      : { resourceId: payload.resourceId, typeId: payload.typeId };
  }
  if (type.startsWith('resource.booking_')) {
    if (
      typeof payload.bookingId !== 'string' ||
      typeof payload.resourceId !== 'string' ||
      typeof payload.typeId !== 'string'
    ) {
      return null;
    }
    return {
      bookingId: payload.bookingId,
      resourceId: payload.resourceId,
      typeId: payload.typeId,
    };
  }
  return null;
}
