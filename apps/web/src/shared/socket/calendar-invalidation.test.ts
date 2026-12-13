import {
  ABSENCE_BROADCAST_EVENTS,
  CALENDAR_EVENTS,
  RESOURCE_EVENTS,
  TASK_EVENTS,
} from '@nodus/contracts';
import { expect, it, vi } from 'vitest';

import { homeKeys } from '../api/home-keys.js';
import { calendarKeys } from '../calendar/calendar-keys.js';
import { pushCalendarKeys } from './calendar-invalidation.js';
import { DOMAIN_EVENTS } from './socket-domain-events.js';

it('подписывается на обезличенный сигнал и синхронизирует встречи, ресурсы и виджет без WS-шторма', () => {
  const push = vi.fn();
  const batcher = { push, dispose: vi.fn(), flush: vi.fn() };
  expect(DOMAIN_EVENTS.filter((name) => name.startsWith('calendar.'))).toEqual([
    CALENDAR_EVENTS.EVENT_CHANGED,
  ]);
  expect(
    pushCalendarKeys(batcher, CALENDAR_EVENTS.EVENT_CHANGED, { eventId: 'a', change: 'updated' }),
  ).toBe(true);
  expect(push).toHaveBeenCalledWith(calendarKeys.meetingsRoot(), 'feed');
  expect(push).toHaveBeenCalledWith(calendarKeys.eventsRoot(), 'list');
  expect(push).toHaveBeenCalledWith(homeKeys.widgetQueries(), 'list');
  expect(push).toHaveBeenCalledWith(calendarKeys.availabilityRoot(), 'list');
  expect(push).toHaveBeenCalledWith(calendarKeys.bookingsRoot(), 'list');
  expect(push).toHaveBeenCalledWith(calendarKeys.bookingDetailRoot(), 'feed');
  expect(push).toHaveBeenCalledWith(calendarKeys.resourcesRoot(), 'list');

  // RSVP не трогает кэш ресурсов и броней.
  push.mockClear();
  expect(
    pushCalendarKeys(batcher, CALENDAR_EVENTS.EVENT_CHANGED, { eventId: 'a', change: 'rsvp' }),
  ).toBe(true);
  expect(push).not.toHaveBeenCalledWith(calendarKeys.bookingsRoot(), 'list');

  push.mockClear();
  expect(pushCalendarKeys(batcher, TASK_EVENTS.TIMER_STARTED, {})).toBe(false);
  expect(push).not.toHaveBeenCalled();
  expect(pushCalendarKeys(batcher, TASK_EVENTS.UPDATED, {})).toBe(false);
  expect(push).toHaveBeenCalledWith(calendarKeys.deadlinesRoot(), 'list');
  expect(pushCalendarKeys(batcher, ABSENCE_BROADCAST_EVENTS[0]!, {})).toBe(false);
  expect(push).toHaveBeenCalledWith(calendarKeys.availabilityRoot(), 'list');

  // Широковещательные события ресурсов обновляют календарь и карточки встреч, но не штормят Главную.
  push.mockClear();
  expect(pushCalendarKeys(batcher, RESOURCE_EVENTS.BOOKING_STATUS_CHANGED, {})).toBe(false);
  expect(push).toHaveBeenCalledWith(calendarKeys.availabilityRoot(), 'list');
  expect(push).toHaveBeenCalledWith(calendarKeys.eventsRoot(), 'list');
  expect(push).toHaveBeenCalledWith(calendarKeys.meetingsRoot(), 'feed');
  expect(push).not.toHaveBeenCalledWith(homeKeys.widgetQueries(), 'list');
});
