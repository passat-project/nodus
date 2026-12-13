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

it('подписывается на обезличенный сигнал и обновляет только затронутую карточку, сетку, занятость и виджет', () => {
  const push = vi.fn();
  const batcher = { push, dispose: vi.fn(), flush: vi.fn() };
  expect(DOMAIN_EVENTS.filter((name) => name.startsWith('calendar.'))).toEqual([
    CALENDAR_EVENTS.EVENT_CHANGED,
  ]);
  expect(pushCalendarKeys(batcher, CALENDAR_EVENTS.EVENT_CHANGED, { eventId: 'a' })).toBe(true);
  expect(push).toHaveBeenCalledWith(calendarKeys.meetingRoot('a'), 'feed');
  expect(push).toHaveBeenCalledWith(calendarKeys.eventsRoot(), 'list');
  expect(push).toHaveBeenCalledWith(homeKeys.widgetQueries(), 'list');
  expect(push).toHaveBeenCalledWith(calendarKeys.availabilityRoot(), 'list');
  push.mockClear();
  expect(pushCalendarKeys(batcher, TASK_EVENTS.TIMER_STARTED, {})).toBe(false);
  expect(push).not.toHaveBeenCalled();
  expect(pushCalendarKeys(batcher, TASK_EVENTS.UPDATED, {})).toBe(false);
  expect(push).toHaveBeenCalledWith(calendarKeys.deadlinesRoot(), 'list');
  expect(pushCalendarKeys(batcher, ABSENCE_BROADCAST_EVENTS[0]!, {})).toBe(false);
  expect(push).toHaveBeenCalledWith(calendarKeys.availabilityRoot(), 'list');
  expect(pushCalendarKeys(batcher, RESOURCE_EVENTS.BOOKING_CANCELLED, {})).toBe(false);
  expect(push).toHaveBeenCalledWith(homeKeys.widgetQueries(), 'list');
});
