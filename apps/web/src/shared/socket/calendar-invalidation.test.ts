import {
  ABSENCE_BROADCAST_EVENTS,
  CALENDAR_EVENTS,
  RESOURCE_EVENTS,
  TASK_EVENTS,
} from '@nodus/contracts';
import { afterEach, expect, it, vi } from 'vitest';

import { homeKeys } from '../api/home-keys.js';
import { useAuthStore } from '../auth-store.js';
import { calendarKeys } from '../calendar/calendar-keys.js';
import { pushCalendarKeys } from './calendar-invalidation.js';
import { DOMAIN_EVENTS } from './socket-domain-events.js';

afterEach(() => {
  useAuthStore.setState({ user: null });
});

it('подписывается на обезличенный сигнал и синхронизирует встречи, ресурсы и виджет без WS-шторма', () => {
  useAuthStore.setState({
    user: { id: 'me-1', email: 'me@nodus.local', displayName: 'Я', permissions: [] } as never,
  });
  const push = vi.fn();
  const batcher = { push, dispose: vi.fn(), flush: vi.fn() };
  expect(DOMAIN_EVENTS.filter((name) => name.startsWith('calendar.'))).toEqual([
    CALENDAR_EVENTS.EVENT_CHANGED,
    CALENDAR_EVENTS.WORK_CALENDAR_CHANGED,
  ]);
  expect(pushCalendarKeys(batcher, CALENDAR_EVENTS.WORK_CALENDAR_CHANGED, { year: 2026 })).toBe(
    true,
  );
  expect(push).toHaveBeenCalledWith(calendarKeys.workCalendarRoot(), 'list');
  push.mockClear();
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

  // Чужой RSVP не дёргает `counters()` и `invitationsRoot()` (защита от O(K²) шторма).
  push.mockClear();
  expect(
    pushCalendarKeys(
      batcher,
      CALENDAR_EVENTS.EVENT_CHANGED,
      { eventId: 'a', change: 'rsvp' },
      undefined,
      'other-user',
    ),
  ).toBe(true);
  expect(push).not.toHaveBeenCalledWith(calendarKeys.bookingsRoot(), 'list');
  expect(push).not.toHaveBeenCalledWith(calendarKeys.counters(), 'list');
  expect(push).not.toHaveBeenCalledWith(calendarKeys.invitationsRoot(), 'list');

  // Собственный RSVP (вторая вкладка) обновляет `counters()` и `invitationsRoot()`.
  push.mockClear();
  expect(
    pushCalendarKeys(
      batcher,
      CALENDAR_EVENTS.EVENT_CHANGED,
      { eventId: 'a', change: 'rsvp' },
      undefined,
      'me-1',
    ),
  ).toBe(true);
  expect(push).toHaveBeenCalledWith(calendarKeys.counters(), 'list');
  expect(push).toHaveBeenCalledWith(calendarKeys.invitationsRoot(), 'list');

  // Перевод личной встречи в «Событие компании» сбрасывает ненулевой счётчик без F5,
  // даже если окно «Приглашения» ещё ни разу не открывалось.
  const qcWithInvite = {
    getQueryData: vi.fn((key: unknown) =>
      JSON.stringify(key) === JSON.stringify(calendarKeys.counters())
        ? {
            buckets: { urgent: 0, important: 1, normal: 0, quiet: 0 },
            invitations: { urgent: 0, important: 1, normal: 0, quiet: 0 },
            requests: { urgent: 0, important: 0, normal: 0, quiet: 0 },
            canReviewRequests: false,
          }
        : undefined,
    ),
  };
  push.mockClear();
  pushCalendarKeys(
    batcher,
    CALENDAR_EVENTS.EVENT_CHANGED,
    { eventId: 'ev-conv', change: 'updated', isCompanyEvent: true, wasCompanyEvent: false },
    qcWithInvite as never,
  );
  expect(push).toHaveBeenCalledWith(calendarKeys.counters(), 'list');
  expect(push).toHaveBeenCalledWith(calendarKeys.invitationsRoot(), 'list');

  // Снятие флага «Событие компании»: broadcast без `inAudience` не штормит `counters()`,
  // а адресный пакет с `inAudience: true` обновляет счётчики приглашённых.
  push.mockClear();
  pushCalendarKeys(
    batcher,
    CALENDAR_EVENTS.EVENT_CHANGED,
    { eventId: 'ev-from-co', change: 'updated', isCompanyEvent: false, wasCompanyEvent: true },
    qcWithInvite as never,
  );
  expect(push).not.toHaveBeenCalledWith(calendarKeys.counters(), 'list');

  push.mockClear();
  pushCalendarKeys(
    batcher,
    CALENDAR_EVENTS.EVENT_CHANGED,
    {
      eventId: 'ev-from-co',
      change: 'updated',
      isCompanyEvent: false,
      wasCompanyEvent: true,
      inAudience: true,
    },
    qcWithInvite as never,
  );
  expect(push).toHaveBeenCalledWith(calendarKeys.counters(), 'list');

  push.mockClear();
  expect(pushCalendarKeys(batcher, TASK_EVENTS.TIMER_STARTED, {})).toBe(false);
  expect(push).not.toHaveBeenCalled();
  expect(pushCalendarKeys(batcher, TASK_EVENTS.UPDATED, {})).toBe(false);
  expect(push).toHaveBeenCalledWith(calendarKeys.deadlinesRoot(), 'list');
  expect(pushCalendarKeys(batcher, ABSENCE_BROADCAST_EVENTS[0]!, {})).toBe(false);
  expect(push).toHaveBeenCalledWith(calendarKeys.availabilityRoot(), 'list');

  // Широковещательные события ресурсов: при `canReviewRequests: false` или пустом кэше
  // `GET /calendar/counters` не штормится.
  push.mockClear();
  const qcNoReview = {
    getQueryData: vi.fn(() => ({
      buckets: { urgent: 0, important: 0, normal: 0, quiet: 0 },
      invitations: { urgent: 0, important: 0, normal: 0, quiet: 0 },
      requests: { urgent: 0, important: 0, normal: 0, quiet: 0 },
      canReviewRequests: false,
    })),
  };
  const qcEmpty = { getQueryData: vi.fn(() => undefined) };
  expect(
    pushCalendarKeys(batcher, RESOURCE_EVENTS.BOOKING_STATUS_CHANGED, {}, qcNoReview as never),
  ).toBe(false);
  expect(push).not.toHaveBeenCalledWith(calendarKeys.counters(), 'list');

  push.mockClear();
  pushCalendarKeys(batcher, RESOURCE_EVENTS.BOOKING_STATUS_CHANGED, {}, qcEmpty as never);
  expect(push).not.toHaveBeenCalledWith(calendarKeys.counters(), 'list');

  // Косметическая правка типа ресурса (без `affectsApproval`) не штормит `counters()`.
  push.mockClear();
  pushCalendarKeys(
    batcher,
    RESOURCE_EVENTS.TYPE_CHANGED,
    { typeId: 't-1', change: 'updated' },
    qcNoReview as never,
  );
  expect(push).not.toHaveBeenCalledWith(calendarKeys.counters(), 'list');

  // Смена прав согласования (`affectsApproval: true`) обновляет счётчики даже при `canReviewRequests: false`.
  push.mockClear();
  pushCalendarKeys(
    batcher,
    RESOURCE_EVENTS.TYPE_CHANGED,
    { typeId: 't-1', change: 'updated', affectsApproval: true },
    qcNoReview as never,
  );
  expect(push).toHaveBeenCalledWith(calendarKeys.counters(), 'list');
});
