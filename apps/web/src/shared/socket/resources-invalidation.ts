import { RESOURCE_BROADCAST_EVENTS, RESOURCE_EVENTS } from '@nodus/contracts';

import { calendarKeys } from '../calendar/calendar-keys.js';
import { customFieldsKeys } from '../custom-fields/queries.js';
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
  _payload?: Record<string, unknown>,
): boolean {
  void _payload;
  if (!RESOURCE_EVENTS_SET.has(type)) return false;
  if (type === RESOURCE_EVENTS.TYPE_CHANGED) {
    batcher.push(calendarKeys.typesRoot(), 'list');
    // Права доступа, цвет и правило согласования типа влияют на ресурсы, брони и доступность.
    batcher.push(calendarKeys.resourcesRoot(), 'list');
    batcher.push(calendarKeys.bookingsRoot(), 'list');
    batcher.push(calendarKeys.bookingDetailRoot(), 'list');
    batcher.push(calendarKeys.availabilityRoot(), 'list');
    // Изменение формы типа ресурса меняет привязки портальных атрибутов (field_bindings).
    batcher.push(customFieldsKeys.all, 'list');
    return true;
  }
  if (type === RESOURCE_EVENTS.CHANGED) {
    batcher.push(calendarKeys.resourcesRoot(), 'list');
    batcher.push(calendarKeys.typesRoot(), 'list');
    // Архивация ресурса могла отменить будущие брони — обновляем и открытые карточки.
    batcher.push(calendarKeys.bookingsRoot(), 'list');
    batcher.push(calendarKeys.bookingDetailRoot(), 'list');
    return true;
  }
  // Все события бронирований (`created`, `updated`, `status_changed`, `cancelled`):
  // инвалидируем bookingDetailRoot целиком, чтобы обновлялись и связанные брони водителя, и серии.
  batcher.push(calendarKeys.bookingsRoot(), 'list');
  batcher.push(calendarKeys.resourcesRoot(), 'list');
  batcher.push(calendarKeys.bookingDetailRoot(), 'feed');
  return true;
}
