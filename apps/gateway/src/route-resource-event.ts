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
  delete (anonEnvelope as Partial<RealtimeEnvelope>).originTabId;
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
    const safe: Record<string, unknown> = { typeId: payload.typeId };
    if (typeof payload.change === 'string') safe.change = payload.change;
    if (payload.affectsApproval === true) safe.affectsApproval = true;
    return safe;
  }
  if (type === RESOURCE_EVENTS.CHANGED) {
    if (typeof payload.resourceId !== 'string' || typeof payload.typeId !== 'string') return null;
    const safe: Record<string, unknown> = {
      resourceId: payload.resourceId,
      typeId: payload.typeId,
    };
    if (typeof payload.change === 'string') safe.change = payload.change;
    if (payload.affectsApproval === true) safe.affectsApproval = true;
    return safe;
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
  if (envelope.type === CALENDAR_EVENTS.WORK_CALENDAR_CHANGED) {
    if (typeof payload.year !== 'number') return;
    const anonEnvelope: RealtimeEnvelope = { ...envelope, payload: { year: payload.year } };
    delete (anonEnvelope as Partial<RealtimeEnvelope>).actorId;
    delete (anonEnvelope as Partial<RealtimeEnvelope>).originTabId;
    io.to(PRESENCE_ROOM).emit(envelope.type, anonEnvelope);
    return;
  }
  if (envelope.type !== CALENDAR_EVENTS.EVENT_CHANGED) return;
  const safePayload: Record<string, unknown> = {};
  if (typeof payload.eventId === 'string') safePayload.eventId = payload.eventId;
  if (typeof payload.change === 'string') safePayload.change = payload.change;
  if (typeof payload.isCompanyEvent === 'boolean') {
    safePayload.isCompanyEvent = payload.isCompanyEvent;
  }
  if (typeof payload.wasCompanyEvent === 'boolean') {
    safePayload.wasCompanyEvent = payload.wasCompanyEvent;
  }
  const safeEnvelope: RealtimeEnvelope = { ...envelope, payload: safePayload };
  const audience = Array.isArray(payload.audience)
    ? payload.audience.filter((id): id is string => typeof id === 'string')
    : [];
  // RSVP на событие компании маршрутизируется адресно в `audience` (без broadcast на всех 170 клиентов).
  if (
    (payload.isCompanyEvent === true || payload.wasCompanyEvent === true) &&
    payload.change !== 'rsvp'
  ) {
    const anonEnvelope: RealtimeEnvelope = { ...safeEnvelope };
    delete (anonEnvelope as Partial<RealtimeEnvelope>).actorId;
    delete (anonEnvelope as Partial<RealtimeEnvelope>).originTabId;
    io.to(PRESENCE_ROOM).emit(envelope.type, anonEnvelope);
    // При снятии флага «Событие компании» уведомляем адресную `audience` флагом `inAudience: true`,
    // чтобы счётчики приглашений обновились только у приглашённых без шторма `PRESENCE_ROOM`.
    if (
      payload.wasCompanyEvent === true &&
      payload.isCompanyEvent === false &&
      audience.length > 0
    ) {
      const targetedEnvelope: RealtimeEnvelope = {
        ...anonEnvelope,
        payload: { ...safePayload, inAudience: true },
      };
      emitToUserRooms(io, targetedEnvelope, audience);
    }
    return;
  }
  emitToUserRooms(io, safeEnvelope, audience);
}
