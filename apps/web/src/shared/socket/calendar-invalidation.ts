import {
  ABSENCE_BROADCAST_EVENTS,
  CALENDAR_EVENTS,
  RESOURCE_BROADCAST_EVENTS,
  TASK_EVENTS,
} from '@nodus/contracts';

import { homeKeys } from '../api/home-keys.js';
import { calendarKeys } from '../calendar/calendar-keys.js';
import type { KeyBatcher } from './invalidation-batcher.js';

const absences = new Set<string>(ABSENCE_BROADCAST_EVENTS);
const resources = new Set<string>(RESOURCE_BROADCAST_EVENTS);
const deadlines = new Set<string>([
  TASK_EVENTS.CREATED,
  TASK_EVENTS.UPDATED,
  TASK_EVENTS.STAGE_CHANGED,
  TASK_EVENTS.STATUS_CHANGED,
  TASK_EVENTS.ASSIGNED,
  TASK_EVENTS.PARTICIPANTS_CHANGED,
  TASK_EVENTS.COMPLETED,
  TASK_EVENTS.DELETED,
]);

/**
 * Инвалидация кэша календаря и связанных срезов при входящих WS-событиях (#471):
 * - `calendar.event_changed`: сетка, занятость, активные карточки (`meetingsRoot` покрывает и `following`-сплит),
 *   виджет Главной и (при `change !== 'rsvp'`) брони/ресурсы;
 * - широковещательные `resource.*`: занятость, сетка встреч и открытые карточки встреч
 *   (без `homeKeys.widgetQueries()`, чтобы не штормить Главную у всех ~170 клиентов).
 */
export function pushCalendarKeys(
  batcher: KeyBatcher,
  type: string,
  payload: Record<string, unknown>,
) {
  if (type === CALENDAR_EVENTS.EVENT_CHANGED) {
    batcher.push(calendarKeys.eventsRoot(), 'list');
    batcher.push(calendarKeys.availabilityRoot(), 'list');
    batcher.push(calendarKeys.meetingsRoot(), 'feed');
    batcher.push(homeKeys.widgetQueries(), 'list');
    if (payload.change !== 'rsvp') {
      batcher.push(calendarKeys.bookingsRoot(), 'list');
      batcher.push(calendarKeys.bookingDetailRoot(), 'feed');
      batcher.push(calendarKeys.resourcesRoot(), 'list');
    }
    return true;
  }
  if (absences.has(type)) batcher.push(calendarKeys.availabilityRoot(), 'list');
  if (resources.has(type)) {
    batcher.push(calendarKeys.availabilityRoot(), 'list');
    batcher.push(calendarKeys.eventsRoot(), 'list');
    batcher.push(calendarKeys.meetingsRoot(), 'feed');
  }
  if (deadlines.has(type)) batcher.push(calendarKeys.deadlinesRoot(), 'list');
  return false;
}
