import { RESOURCE_BROADCAST_EVENTS, RESOURCE_EVENTS } from '@nodus/contracts';

import { calendarKeys } from '../calendar/calendar-keys.js';
import type { KeyBatcher } from './invalidation-batcher.js';

/** Набор всех доменных событий ресурсов, перехватываемых для WS-инвалидации. */
const RESOURCE_EVENTS_SET = new Set<string>(RESOURCE_BROADCAST_EVENTS);

/**
 * Инвалидация кэша TanStack Query по WS-событиям ресурсов (#470, Р8):
 * - `resource.type_changed` обновляет список типов ресурсов;
 * - `resource.changed` обновляет список ресурсов и типов (счётчики);
 * - `resource.booking_*` обновляет окна Ганта, остатки ресурсов и открытую карточку брони.
 */
export function pushResourceKeys(
  batcher: KeyBatcher,
  type: string,
  payload: Record<string, unknown>,
): boolean {
  if (!RESOURCE_EVENTS_SET.has(type)) return false;
  if (type === RESOURCE_EVENTS.TYPE_CHANGED) {
    batcher.push(calendarKeys.typesRoot(), 'list');
    return true;
  }
  if (type === RESOURCE_EVENTS.CHANGED) {
    batcher.push(calendarKeys.resourcesRoot(), 'list');
    batcher.push(calendarKeys.typesRoot(), 'list');
    return true;
  }
  // Все события бронирований (`created`, `updated`, `status_changed`, `cancelled`).
  batcher.push(calendarKeys.bookingsRoot(), 'list');
  batcher.push(calendarKeys.resourcesRoot(), 'list');
  const bookingId = typeof payload.bookingId === 'string' ? payload.bookingId : null;
  if (bookingId) {
    batcher.push(calendarKeys.booking(bookingId), 'feed');
  } else {
    batcher.push(calendarKeys.bookingDetailRoot(), 'list');
  }
  return true;
}
