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

/** У связанных модулей есть и собственные обработчики: поглощаем только изменения встречи. */
export function pushCalendarKeys(
  batcher: KeyBatcher,
  type: string,
  payload: Record<string, unknown>,
) {
  if (type === CALENDAR_EVENTS.EVENT_CHANGED) {
    batcher.push(calendarKeys.eventsRoot(), 'list');
    batcher.push(calendarKeys.availabilityRoot(), 'list');
    if (typeof payload.eventId === 'string')
      batcher.push(calendarKeys.meetingRoot(payload.eventId), 'feed');
    batcher.push(homeKeys.widgetQueries(), 'list');
    return true;
  }
  if (absences.has(type)) batcher.push(calendarKeys.availabilityRoot(), 'list');
  if (resources.has(type)) {
    batcher.push(calendarKeys.availabilityRoot(), 'list');
    batcher.push(homeKeys.widgetQueries(), 'list');
  }
  if (deadlines.has(type)) batcher.push(calendarKeys.deadlinesRoot(), 'list');
  return false;
}
