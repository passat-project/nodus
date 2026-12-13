import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ErrorCode, meetingAvailabilitySchema, meetingSchema } from '@nodus/contracts';

import { EventDispatcher } from '../../src/core/events/event-dispatcher.js';
import { quiesceOutbox } from './outbox-test-utils.js';
import {
  runTag,
  setupCalendarFixture,
  type CalendarTestFixture,
} from './calendar-resources.fixtures.js';

/**
 * Регрессионный интеграционный тест на исправления безопасности и целостности Волны 1 (#471):
 * - запрет самодобавления разового гостя (`scope: 'this'`) в приватную серию через `rsvp scope='all'`;
 * - запрет `PATCH /resources/bookings/:id` для броней, привязанных к встрече (`409`);
 * - субботний старт с правилом `weekdays` возвращает 201 без 404;
 * - авторизация `excludeEventId` в `POST /calendar/availability` (защита от оракула);
 * - архивация ресурса с `cancelFutureBookings: true` отцепляет его от встречи и уведомляет организатора.
 */
describe('Calendar meetings Wave 1 security & integrity regressions (#471)', () => {
  let ctx: CalendarTestFixture;
  let roomTypeId: string;
  const createdEventIds: string[] = [];

  beforeAll(async () => {
    ctx = await setupCalendarFixture();
    const roomType = await ctx.createType({
      name: runTag('ЗалыW1'),
      icon: 'DoorOpen',
      color: 'indigo',
      defaultScale: 'day',
      allowOpenEnded: false,
      allowQuantityPool: false,
      requiresApproval: false,
      linkedResourceTypeId: null,
      linkedResourceOptional: true,
      access: {
        book: { mode: 'all' },
        manageResources: { mode: 'restricted', roleIds: [], departmentIds: [], userIds: [] },
      },
    });
    roomTypeId = roomType.id;
  }, 60_000);

  afterAll(async () => {
    if (!ctx) return;
    if (createdEventIds.length > 0) {
      await ctx.fx.prisma.calendarReminder.deleteMany({
        where: { entityId: { in: createdEventIds } },
      });
      await ctx.fx.prisma.calendarEvent.deleteMany({ where: { id: { in: createdEventIds } } });
    }
    await ctx.cleanup();
  }, 60_000);

  it('разовый гость из scope=this не может самодобавиться в приватную серию через rsvp scope=all', async () => {
    const day1 = '2030-08-05T07:00:00.000Z';
    const day1End = '2030-08-05T08:00:00.000Z';
    const createRes = await ctx.fx.api(ctx.user, 'POST', '/calendar/events', {
      body: {
        title: 'Закрытая серия',
        description: null,
        startsAt: day1,
        endsAt: day1End,
        allDay: false,
        recurrence: { frequency: 'daily', interval: 1, count: 3 },
        isCompanyEvent: false,
        visibility: 'private',
        reminderMinutes: [],
        attendeeIds: [],
        resources: [],
      },
    });
    expect(createRes.status).toBe(201);
    const ev = meetingSchema.parse(await createRes.json());
    createdEventIds.push(ev.id);

    // Добавляем ctx.driver только на 1-е вхождение (`scope: 'this'`).
    const patchRes = await ctx.fx.api(ctx.user, 'PATCH', `/calendar/events/${ev.id}`, {
      body: { occurrenceStart: day1, scope: 'this', attendeeIds: [ctx.driver.id] },
    });
    expect(patchRes.status).toBe(200);

    // Попытка разового гостя ответить на ВСЮ серию (`scope: 'all'`) → 404.
    const attackRes = await ctx.fx.api(ctx.driver, 'POST', `/calendar/events/${ev.id}/rsvp`, {
      body: { occurrenceStart: day1, scope: 'all', status: 'accepted' },
    });
    expect(attackRes.status).toBe(404);

    // Чужой `excludeEventId` в availability не раскрывает приватную встречу.
    const availRes = await ctx.fx.api(ctx.aho, 'POST', '/calendar/availability', {
      body: {
        from: '2030-08-05T00:00:00.000Z',
        to: '2030-08-06T00:00:00.000Z',
        startsAt: day1,
        endsAt: day1End,
        userIds: [ctx.user.id],
        resources: [],
        excludeEventId: ev.id,
        excludeOccurrenceStart: day1,
      },
    });
    expect(availRes.status).toBe(200);
    const avail = meetingAvailabilitySchema.parse(await availRes.json());
    expect(avail.users.find((u) => u.userId === ctx.user.id)?.busy).toHaveLength(1);
  });

  it('субботний старт с weekdays возвращает 201, PATCH event-брони даёт 409, архивация отцепляет ресурс', async () => {
    // 2030-08-10 — суббота; первое будничное вхождение — понедельник 2030-08-12.
    const satRes = await ctx.fx.api(ctx.user, 'POST', '/calendar/events', {
      body: {
        title: 'Будничная серия со старта в субботу',
        description: null,
        startsAt: '2030-08-10T07:00:00.000Z',
        endsAt: '2030-08-10T08:00:00.000Z',
        allDay: false,
        recurrence: { frequency: 'weekdays', interval: 1, count: 2 },
        isCompanyEvent: false,
        visibility: 'default',
        reminderMinutes: [],
        attendeeIds: [],
        resources: [],
      },
    });
    expect(satRes.status, await satRes.clone().text()).toBe(201);
    const satEv = meetingSchema.parse(await satRes.json());
    createdEventIds.push(satEv.id);
    expect(satEv.occurrenceStart.startsWith('2030-08-12')).toBe(true);

    const room = await ctx.createResource(ctx.admin, {
      typeId: roomTypeId,
      name: runTag('ЗалАрхив'),
      quantity: 1,
    });
    const evRes = await ctx.fx.api(ctx.user, 'POST', '/calendar/events', {
      body: {
        title: 'Встреча в архивируемом зале',
        description: null,
        startsAt: '2030-08-15T07:00:00.000Z',
        endsAt: '2030-08-15T08:00:00.000Z',
        allDay: false,
        recurrence: null,
        isCompanyEvent: false,
        visibility: 'default',
        reminderMinutes: [],
        attendeeIds: [],
        resources: [
          { resourceId: room.id, withLinked: false, linkedResourceId: null, customFields: {} },
        ],
      },
    });
    expect(evRes.status).toBe(201);
    const ev = meetingSchema.parse(await evRes.json());
    createdEventIds.push(ev.id);
    const bookingId = ev.resources[0]!.bookingId!;

    // Прямое редактирование брони, привязанной к встрече → 409 RESOURCE_BOOKING_INVALID_STATE.
    const patchBooking = await ctx.fx.api(ctx.user, 'PATCH', `/resources/bookings/${bookingId}`, {
      body: { title: 'Попытка обхода' },
    });
    expect(patchBooking.status).toBe(409);
    expect(((await patchBooking.json()) as { code: string }).code).toBe(
      ErrorCode.RESOURCE_BOOKING_INVALID_STATE,
    );

    // Архивация ресурса отцепляет его от встречи и шлёт `calendar.resource_detached`.
    const archiveRes = await ctx.fx.api(ctx.admin, 'POST', `/resources/${room.id}/archive`, {
      body: { cancelFutureBookings: true },
    });
    expect(archiveRes.status, await archiveRes.clone().text()).toBe(200);
    await quiesceOutbox(ctx.fx.app.get(EventDispatcher));

    const notice = await ctx.fx.prisma.notification.findFirst({
      where: {
        userId: ctx.user.id,
        sourceType: 'calendar_event',
        sourceId: ev.id,
        kind: 'calendar.resource_detached',
      },
    });
    expect(notice).toBeTruthy();
  });
});
