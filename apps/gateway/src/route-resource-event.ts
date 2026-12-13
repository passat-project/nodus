import type { Server } from 'socket.io';
import {
  CALENDAR_EVENTS,
  RESOURCE_BROADCAST_EVENTS,
  RESOURCE_EVENTS,
  type RealtimeEnvelope,
} from '@nodus/contracts';

import { emitToUserRooms } from './route-task-event.ts';
import { PRESENCE_ROOM } from './rooms.ts';

/** Строгий белый список событий ресурсов для broadcast в `PRESENCE_ROOM` (исключает персональные `booking_return_due`). */
const RESOURCE_BROADCAST_SET = new Set<string>(RESOURCE_BROADCAST_EVENTS);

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
  if (!RESOURCE_BROADCAST_SET.has(type)) return null;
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

/**
 * Маршрутизация событий встреч календаря (`calendar.*`, #471 Р7):
 * в WS идёт только `calendar.event_changed` с узким payload (`eventId`, `change`, `isCompanyEvent`).
 * События компании (`isCompanyEvent || wasCompanyEvent`) уходят в `PRESENCE_ROOM` без `actorId`,
 * личные и командные — строго в user-комнаты `audience`.
 */
export function routeCalendarEvent(
  io: Server,
  envelope: RealtimeEnvelope,
  payload: Record<string, unknown>,
): void {
  if (envelope.type !== CALENDAR_EVENTS.EVENT_CHANGED) return;
  const safePayload: Record<string, unknown> = {};
  if (typeof payload.eventId === 'string') safePayload.eventId = payload.eventId;
  if (typeof payload.change === 'string') safePayload.change = payload.change;
  if (typeof payload.isCompanyEvent === 'boolean') {
    safePayload.isCompanyEvent = payload.isCompanyEvent;
  }
  const safeEnvelope: RealtimeEnvelope = { ...envelope, payload: safePayload };
  // RSVP на событие компании маршрутизируется адресно в `audience` (без broadcast на всех 170 клиентов).
  if (
    (payload.isCompanyEvent === true || payload.wasCompanyEvent === true) &&
    payload.change !== 'rsvp'
  ) {
    const anonEnvelope: RealtimeEnvelope = { ...safeEnvelope };
    delete (anonEnvelope as Partial<RealtimeEnvelope>).actorId;
    io.to(PRESENCE_ROOM).emit(envelope.type, anonEnvelope);
    return;
  }
  const audience = Array.isArray(payload.audience)
    ? payload.audience.filter((id): id is string => typeof id === 'string')
    : [];
  emitToUserRooms(io, safeEnvelope, audience);
}
