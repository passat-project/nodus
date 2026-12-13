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
  const createdConversationIds: string[] = [];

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
    if (createdConversationIds.length > 0) {
      await ctx.fx.prisma.conversation.deleteMany({
        where: { id: { in: createdConversationIds } },
      });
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

    // Попытка разового гостя создать/открыть общий чат приватной серии → 404 (без захвата ownership).
    const guestChatRes = await ctx.fx.api(ctx.driver, 'POST', `/calendar/events/${ev.id}/chat`, {
      body: { occurrenceStart: day1 },
    });
    expect(guestChatRes.status).toBe(404);

    // Организатор открывает чат серии из дня с разовым гостем — гость не попадает в состав чата серии.
    const orgChatRes = await ctx.fx.api(ctx.user, 'POST', `/calendar/events/${ev.id}/chat`, {
      body: { occurrenceStart: day1 },
    });
    expect(orgChatRes.status, await orgChatRes.clone().text()).toBe(200);
    const chatData = (await orgChatRes.json()) as { id: string };
    createdConversationIds.push(chatData.id);
    const guestMembership = await ctx.fx.prisma.conversationMember.findUnique({
      where: { conversationId_userId: { conversationId: chatData.id, userId: ctx.driver.id } },
    });
    expect(guestMembership).toBeNull();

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

    // Посторонний при PATCH скрытой брони получает 403 (а не 409-оракул привязки к встрече).
    const foreignPatch = await ctx.fx.api(ctx.driver, 'PATCH', `/resources/bookings/${bookingId}`, {
      body: { title: 'Попытка разведки' },
    });
    expect(foreignPatch.status).toBe(403);

    // Прямое редактирование брони её владельцем → 409 RESOURCE_BOOKING_INVALID_STATE.
    const patchBooking = await ctx.fx.api(ctx.user, 'PATCH', `/resources/bookings/${bookingId}`, {
      body: { title: 'Попытка обхода' },
    });
    expect(patchBooking.status).toBe(409);
    expect(((await patchBooking.json()) as { code: string }).code).toBe(
      ErrorCode.RESOURCE_BOOKING_INVALID_STATE,
    );

    // Серия с переопределённым ресурсом `RoomB` в одном дне: перенос времени без `patch.resources`
    // должен заблокировать `RoomB` по 4-шаговому протоколу и вернуть 200 без ложного 409.
    const roomB = await ctx.createResource(ctx.admin, {
      typeId: roomTypeId,
      name: runTag('ЗалОверрайд'),
      quantity: 1,
    });
    const seriesDay1 = '2030-08-20T07:00:00.000Z';
    const seriesRes = await ctx.fx.api(ctx.user, 'POST', '/calendar/events', {
      body: {
        title: 'Серия с переопределением ресурса',
        description: null,
        startsAt: seriesDay1,
        endsAt: '2030-08-20T08:00:00.000Z',
        allDay: false,
        recurrence: { frequency: 'daily', interval: 1, count: 2 },
        isCompanyEvent: false,
        visibility: 'default',
        reminderMinutes: [],
        attendeeIds: [],
        resources: [],
      },
    });
    expect(seriesRes.status).toBe(201);
    const seriesEv = meetingSchema.parse(await seriesRes.json());
    createdEventIds.push(seriesEv.id);
    const attachRoomB = await ctx.fx.api(ctx.user, 'PATCH', `/calendar/events/${seriesEv.id}`, {
      body: {
        occurrenceStart: seriesDay1,
        scope: 'this',
        resources: [
          { resourceId: roomB.id, withLinked: false, linkedResourceId: null, customFields: {} },
        ],
      },
    });
    expect(attachRoomB.status, await attachRoomB.clone().text()).toBe(200);
    const moveWithoutResources = await ctx.fx.api(
      ctx.user,
      'PATCH',
      `/calendar/events/${seriesEv.id}`,
      {
        body: {
          occurrenceStart: seriesDay1,
          scope: 'this',
          startsAt: '2030-08-20T09:00:00.000Z',
          endsAt: '2030-08-20T10:00:00.000Z',
        },
      },
    );
    expect(moveWithoutResources.status, await moveWithoutResources.clone().text()).toBe(200);
    const moved = meetingSchema.parse(await moveWithoutResources.json());
    expect(moved.resources.some((r) => r.resourceId === roomB.id && r.bookingId)).toBe(true);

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
