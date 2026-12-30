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
import { hasAnyUnread } from '../chat/priority-count-badge.js';
import { isOwnEvent } from './echo-batcher.js';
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
 * - `calendar.event_changed`:
 *   - при `change === 'rsvp'`: счётчики и приглашения обновляются только у самого автора RSVP
 *     (синхронизация второй вкладки), без `O(K²)` шторма на остальных участников встречи;
 *   - для событий компании (`isCompanyEvent === true`): счётчики обновляются только при переводе
 *     личной встречи в корпоративную (`wasCompanyEvent === false`) у клиентов с непустым кэшем/счётчиком
 *     либо если встреча уже в кэше приглашений;
 *   - при снятии флага компании (`wasCompanyEvent === true && !isCompanyEvent`): только для адресной
 *     `audience` (`inAudience === true`), без шторма `PRESENCE_ROOM`;
 * - широковещательные `resource.*`: `counters` обновляется строго при `canReviewRequests === true`
 *   или при изменении прав согласования (`affectsApproval === true`), исключая штормы на косметических правках
 *   и при пустом/ошибочном кэше счётчиков.
 */
export function pushCalendarKeys(
  batcher: KeyBatcher,
  type: string,
  payload: Record<string, unknown>,
  queryClient?: QueryClient,
  actorId?: string | null,
) {
  if (type === CALENDAR_EVENTS.WORK_CALENDAR_CHANGED) {
    batcher.push(calendarKeys.workCalendarRoot(), 'list');
    return true;
  }
  if (type === CALENDAR_EVENTS.EVENT_CHANGED) {
    batcher.push(calendarKeys.eventsRoot(), 'list');
    batcher.push(calendarKeys.availabilityRoot(), 'list');
    batcher.push(calendarKeys.meetingsRoot(), 'feed');
    batcher.push(homeKeys.widgetQueries(), 'list');

    const cachedCounters = queryClient?.getQueryData<CalendarCounters>(calendarKeys.counters());
    const cachedInvites = queryClient?.getQueryData<CalendarInvitationsResponse>(
      calendarKeys.invitationsRoot(),
    );
    const eventId = typeof payload.eventId === 'string' ? payload.eventId : null;
    const isRsvp = payload.change === 'rsvp';
    const isCompany = payload.isCompanyEvent === true;
    const wasCompany = payload.wasCompanyEvent === true;
    const inInvitesCache = Boolean(
      eventId && cachedInvites?.items.some((i) => i.eventId === eventId),
    );

    let affectsInvites: boolean;
    if (isRsvp) {
      // Чужой RSVP не меняет личный счётчик приглашений других коллег; синхронизируем только свои вкладки.
      affectsInvites = isOwnEvent(actorId ?? null);
    } else if (isCompany) {
      // Перевод личной встречи в «Событие компании» сбрасывает бейдж даже при ещё не открывавшемся окне.
      const convertedToCompany = payload.wasCompanyEvent === false;
      affectsInvites =
        inInvitesCache ||
        (convertedToCompany && (!cachedCounters || hasAnyUnread(cachedCounters.invitations)));
    } else if (wasCompany) {
      // Broadcast при снятии флага компании: счётчики дёргаем только для адресной `audience`.
      affectsInvites = payload.inAudience === true || inInvitesCache;
    } else {
      affectsInvites = true;
    }

    if (affectsInvites) {
      batcher.push(calendarKeys.counters(), 'list');
      batcher.push(calendarKeys.invitationsRoot(), 'list');
    }
    if (!isRsvp) {
      batcher.push(calendarKeys.bookingsRoot(), 'list');
      batcher.push(calendarKeys.bookingDetailRoot(), 'feed');
      batcher.push(calendarKeys.resourcesRoot(), 'list');
      if (cachedCounters?.canReviewRequests === true) {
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
      (type === RESOURCE_EVENTS.TYPE_CHANGED || type === RESOURCE_EVENTS.CHANGED) &&
      payload.affectsApproval === true;
    if (authorityChanged || cachedCounters?.canReviewRequests === true) {
      batcher.push(calendarKeys.counters(), 'list');
    }
  }
  if (deadlines.has(type)) batcher.push(calendarKeys.deadlinesRoot(), 'list');
  return false;
}
