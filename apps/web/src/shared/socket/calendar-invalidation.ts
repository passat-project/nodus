import type { QueryClient } from '@tanstack/react-query';
import {
  ABSENCE_BROADCAST_EVENTS,
  CALENDAR_EVENTS,
  RESOURCE_BROADCAST_EVENTS,
  RESOURCE_EVENTS,
  TASK_EVENTS,
  type CalendarCounters,
  type CalendarInvitationsResponse,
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
 * Инвалидация кэша календаря и связанных срезов при входящих WS-событиях (#471, #1495):
 * - `calendar.event_changed`: сетка, занятость, активные карточки (`meetingsRoot` покрывает и `following`-сплит),
 *   виджет Главной, счётчики/приглашения (для событий компании — только если встреча уже в кэше приглашений,
 *   чтобы не штормить 170 клиентов) и (при `change !== 'rsvp'`) брони/ресурсы;
 * - широковещательные `resource.*`: занятость, сетка встреч, карточки, очередь заявок (`approvalRequestsRoot`,
 *   активна только при открытом окне) и `counters` (только если клиент имеет права согласования либо
 *   изменились права типа/ответственный — без шторма `GET /calendar/counters` на 170 клиентах).
 */
export function pushCalendarKeys(
  batcher: KeyBatcher,
  type: string,
  payload: Record<string, unknown>,
  queryClient?: QueryClient,
) {
  if (type === CALENDAR_EVENTS.EVENT_CHANGED) {
    batcher.push(calendarKeys.eventsRoot(), 'list');
    batcher.push(calendarKeys.availabilityRoot(), 'list');
    batcher.push(calendarKeys.meetingsRoot(), 'feed');
    batcher.push(homeKeys.widgetQueries(), 'list');
    const isCompany = payload.isCompanyEvent === true;
    const eventId = typeof payload.eventId === 'string' ? payload.eventId : null;
    const cachedInvites = queryClient?.getQueryData<CalendarInvitationsResponse>(
      calendarKeys.invitationsRoot(),
    );
    const affectsInvites =
      !isCompany || Boolean(eventId && cachedInvites?.items.some((i) => i.eventId === eventId));
    if (affectsInvites) {
      batcher.push(calendarKeys.counters(), 'list');
      batcher.push(calendarKeys.invitationsRoot(), 'list');
    }
    if (payload.change !== 'rsvp') {
      batcher.push(calendarKeys.bookingsRoot(), 'list');
      batcher.push(calendarKeys.bookingDetailRoot(), 'feed');
      batcher.push(calendarKeys.resourcesRoot(), 'list');
      const cachedCounters = queryClient?.getQueryData<CalendarCounters>(calendarKeys.counters());
      if (cachedCounters?.canReviewRequests !== false) {
        batcher.push(calendarKeys.approvalRequestsRoot(), 'list');
        if (!affectsInvites) batcher.push(calendarKeys.counters(), 'list');
      }
    }
    return true;
  }
  if (absences.has(type)) batcher.push(calendarKeys.availabilityRoot(), 'list');
  if (resources.has(type)) {
    batcher.push(calendarKeys.availabilityRoot(), 'list');
    batcher.push(calendarKeys.eventsRoot(), 'list');
    batcher.push(calendarKeys.meetingsRoot(), 'feed');
    batcher.push(calendarKeys.approvalRequestsRoot(), 'list');
    const cachedCounters = queryClient?.getQueryData<CalendarCounters>(calendarKeys.counters());
    const authorityChanged =
      type === RESOURCE_EVENTS.TYPE_CHANGED || type === RESOURCE_EVENTS.CHANGED;
    if (authorityChanged || cachedCounters?.canReviewRequests !== false) {
      batcher.push(calendarKeys.counters(), 'list');
    }
  }
  if (deadlines.has(type)) batcher.push(calendarKeys.deadlinesRoot(), 'list');
  return false;
}
