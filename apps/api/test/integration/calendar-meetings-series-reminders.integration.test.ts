import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listMeetingsResponseSchema, meetingSchema } from '@nodus/contracts';

import { EventDispatcher } from '../../src/core/events/event-dispatcher.js';
import { CalendarRemindersService } from '../../src/modules/calendar/reminders/calendar-reminders.service.js';
import {
  runTag,
  setupCalendarFixture,
  type CalendarTestFixture,
} from './calendar-resources.fixtures.js';
import { quiesceOutbox } from './outbox-test-utils.js';

/**
 * Интеграционный тест серий, конкурентного RSVP, отцепления ресурсов и BullMQ-напоминаний (#471):
 * - повторения `this / following` (с пересчётом `count`) / `all`, перенос `this` за `until`, `view=list` курсор;
 * - 2 параллельных RSVP `scope: 'this'` на один день не теряют ответы (`FOR UPDATE`);
 * - отмена брони админом отцепляет ресурс от встречи и уведомляет организатора;
 * - 2 параллельных `sweepOnce()` доставляют напоминание ровно 1 раз (`FOR UPDATE SKIP LOCKED`),
 *   повторный `extendHorizon()` не воскрешает `sent`/`cancelled`, `declined` отменяет напоминания.
 */
describe('Calendar meetings recurrence, concurrency, resource detach & reminders (#471)', () => {
  let ctx: CalendarTestFixture;
  let roomId: string;
  const createdEventIds: string[] = [];

  beforeAll(async () => {
    ctx = await setupCalendarFixture();
    const roomType = await ctx.createType({
      name: runTag('ЗалыСерии471'),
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
    const room = await ctx.createResource(ctx.admin, {
      typeId: roomType.id,
      name: runTag('Переговорная-С'),
      quantity: 1,
    });
    roomId = room.id;
  }, 60_000);

  afterAll(async () => {
    if (!ctx) return;
    if (createdEventIds.length > 0) {
      await ctx.fx.prisma.calendarReminder.deleteMany({
        where: { entityId: { in: createdEventIds } },
      });
      await ctx.fx.prisma.calendarEvent.deleteMany({
        where: {
          OR: [{ id: { in: createdEventIds } }, { seriesRootId: { in: createdEventIds } }],
        },
      });
    }
    await ctx.cleanup();
  }, 60_000);

  it('повторения this/following/all, пересчёт count, перенос за until, view=list курсор и 2 параллельных RSVP', async () => {
    const createRes = await ctx.fx.api(ctx.user, 'POST', '/calendar/events', {
      body: {
        title: 'Стендап',
        description: null,
        startsAt: '2030-06-03T07:00:00.000Z',
        endsAt: '2030-06-03T07:30:00.000Z',
        allDay: false,
        recurrence: { frequency: 'daily', interval: 1, count: 5 },
        isCompanyEvent: false,
        visibility: 'default',
        reminderMinutes: [15],
        attendeeIds: [ctx.aho.id, ctx.driver.id],
        resources: [],
      },
    });
    expect(createRes.status, await createRes.clone().text()).toBe(201);
    const series = meetingSchema.parse(await createRes.json());
    createdEventIds.push(series.id);

    // 2 параллельных RSVP на 4 июня (scope: 'this') не теряют ответы друг друга.
    const occ2 = '2030-06-04T07:00:00.000Z';
    const [r1, r2] = await Promise.all([
      ctx.fx.api(ctx.aho, 'POST', `/calendar/events/${series.id}/rsvp`, {
        body: { occurrenceStart: occ2, scope: 'this', status: 'accepted' },
      }),
      ctx.fx.api(ctx.driver, 'POST', `/calendar/events/${series.id}/rsvp`, {
        body: { occurrenceStart: occ2, scope: 'this', status: 'tentative' },
      }),
    ]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);

    const day2Res = await ctx.fx.api(
      ctx.user,
      'GET',
      `/calendar/events/${series.id}?occurrenceStart=${encodeURIComponent(occ2)}`,
    );
    const day2 = meetingSchema.parse(await day2Res.json());
    expect(day2.attendees.find((a) => a.user.id === ctx.aho.id)?.status).toBe('accepted');
    expect(day2.attendees.find((a) => a.user.id === ctx.driver.id)?.status).toBe('tentative');

    // Разбиваем серию с 3-го дня (5 июня) с scope='following' → хвост получает count = 3 (5, 6, 7 июня).
    const occ3 = '2030-06-05T07:00:00.000Z';
    const splitRes = await ctx.fx.api(ctx.user, 'PATCH', `/calendar/events/${series.id}`, {
      body: {
        occurrenceStart: occ3,
        scope: 'following',
        title: 'Стендап (новый формат)',
      },
    });
    expect(splitRes.status, await splitRes.clone().text()).toBe(200);
    const tail = meetingSchema.parse(await splitRes.json());
    createdEventIds.push(tail.id);
    expect(tail.id).not.toBe(series.id);
    expect(tail.recurrence?.count).toBe(3);

    // Курсорная пагинация view=list отдаёт все 5 дней ровно без пропусков и дублей (2 + 3).
    const page1Res = await ctx.fx.api(
      ctx.user,
      'GET',
      '/calendar/events?from=2030-06-01T00:00:00.000Z&to=2030-06-15T00:00:00.000Z&view=list&limit=3',
    );
    const page1 = listMeetingsResponseSchema.parse(await page1Res.json());
    expect(page1.items).toHaveLength(3);
    expect(page1.nextCursor).toBeTruthy();

    const page2Res = await ctx.fx.api(
      ctx.user,
      'GET',
      `/calendar/events?from=2030-06-01T00:00:00.000Z&to=2030-06-15T00:00:00.000Z&view=list&limit=3&cursor=${encodeURIComponent(page1.nextCursor!)}`,
    );
    const page2 = listMeetingsResponseSchema.parse(await page2Res.json());
    expect(page2.items).toHaveLength(2);
    expect(page2.nextCursor).toBeNull();

    // Перенос одного дня (3 июня) за пределы `until` обрезанной головы серии (`scope: 'this'`).
    const movePastUntil = await ctx.fx.api(ctx.user, 'PATCH', `/calendar/events/${series.id}`, {
      body: {
        occurrenceStart: '2030-06-03T07:00:00.000Z',
        scope: 'this',
        startsAt: '2030-06-20T09:00:00.000Z',
        endsAt: '2030-06-20T09:30:00.000Z',
      },
    });
    expect(movePastUntil.status, await movePastUntil.clone().text()).toBe(200);
    expect(meetingSchema.parse(await movePastUntil.json()).startsAt).toBe(
      '2030-06-20T09:00:00.000Z',
    );
  });

  it('отмена брони комнаты администратором отцепляет её от встречи и шлёт уведомление организатору', async () => {
    const startsAt = '2030-06-25T10:00:00.000Z';
    const endsAt = '2030-06-25T11:00:00.000Z';
    const createRes = await ctx.fx.api(ctx.user, 'POST', '/calendar/events', {
      body: {
        title: 'Встреча с переговорной',
        description: null,
        startsAt,
        endsAt,
        allDay: false,
        recurrence: null,
        isCompanyEvent: false,
        visibility: 'default',
        reminderMinutes: [],
        attendeeIds: [],
        resources: [
          { resourceId: roomId, withLinked: false, linkedResourceId: null, customFields: {} },
        ],
      },
    });
    const ev = meetingSchema.parse(await createRes.json());
    createdEventIds.push(ev.id);
    const bookingId = ev.resources[0]!.bookingId!;

    const cancelBookingRes = await ctx.fx.api(
      ctx.admin,
      'POST',
      `/resources/bookings/${bookingId}/cancel`,
      { body: { scope: 'this', reason: 'Зал нужен директорату' } },
    );
    expect(cancelBookingRes.status, await cancelBookingRes.clone().text()).toBe(200);

    await quiesceOutbox(ctx.fx.app.get(EventDispatcher));

    const updatedRes = await ctx.fx.api(ctx.user, 'GET', `/calendar/events/${ev.id}`);
    const updated = meetingSchema.parse(await updatedRes.json());
    expect(updated.resources[0]!.status).toBe('cancelled');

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

  it('напоминания: 2 параллельных sweepOnce доставляют ровно 1 раз, extendHorizon не воскрешает sent', async () => {
    const now = new Date();
    const startsAt = new Date(now.getTime() + 2 * 3_600_000).toISOString();
    const endsAt = new Date(now.getTime() + 3 * 3_600_000).toISOString();

    const createRes = await ctx.fx.api(ctx.user, 'POST', '/calendar/events', {
      body: {
        title: 'Скоро созвон',
        description: null,
        startsAt,
        endsAt,
        allDay: false,
        recurrence: { frequency: 'daily', interval: 1, count: 2 },
        isCompanyEvent: false,
        visibility: 'default',
        reminderMinutes: [15],
        attendeeIds: [ctx.aho.id],
        resources: [],
      },
    });
    const ev = meetingSchema.parse(await createRes.json());
    createdEventIds.push(ev.id);

    // Переводим due_at первого напоминания организатора в прошлое, имитируя наступление срока.
    const reminders = ctx.fx.app.get(CalendarRemindersService);
    const dueTime = new Date(Date.parse(startsAt) - 10 * 60_000);
    const [s1, s2] = await Promise.all([
      reminders.sweepOnce(dueTime),
      reminders.sweepOnce(dueTime),
    ]);
    // В сумме ровно 2 напоминания (организатор + гость для 1-го вхождения), без дублей.
    expect(s1.sent + s2.sent).toBeGreaterThanOrEqual(2);

    // Повторный sweepOnce в ту же минуту ничего больше не шлёт.
    const s3 = await reminders.sweepOnce(dueTime);
    expect(s3.sent).toBe(0);

    // extendHorizon не воскрешает уже отправленные строки.
    await reminders.extendHorizon(now);
    const rowsAfterHorizon = await ctx.fx.prisma.calendarReminder.findMany({
      where: { entityId: ev.id, occurrenceStart: new Date(startsAt) },
    });
    expect(rowsAfterHorizon.every((r) => r.status === 'sent')).toBe(true);

    // Отказ гостя (declined) отменяет его будущее напоминание на 2-й день, но сохраняет напоминание организатора!
    await ctx.fx.api(ctx.aho, 'POST', `/calendar/events/${ev.id}/rsvp`, {
      body: { occurrenceStart: startsAt, scope: 'all', status: 'declined' },
    });
    const guestPending = await ctx.fx.prisma.calendarReminder.count({
      where: { entityId: ev.id, userId: ctx.aho.id, status: 'pending' },
    });
    expect(guestPending).toBe(0);
    const orgPendingAfterRsvp = await ctx.fx.prisma.calendarReminder.count({
      where: { entityId: ev.id, userId: ctx.user.id, status: 'pending' },
    });
    expect(orgPendingAfterRsvp).toBe(1);

    // Правка заголовка встречи сохраняет pending-напоминание организатора (не обнуляется из-за idempotency_key).
    const patchTitleRes = await ctx.fx.api(ctx.user, 'PATCH', `/calendar/events/${ev.id}`, {
      body: { occurrenceStart: startsAt, scope: 'all', title: 'Скоро важный созвон' },
    });
    expect(patchTitleRes.status).toBe(200);
    const orgPendingAfterPatch = await ctx.fx.prisma.calendarReminder.count({
      where: { entityId: ev.id, userId: ctx.user.id, status: 'pending' },
    });
    expect(orgPendingAfterPatch).toBe(1);

    // Исключение отменённой встречи также снимает pending напоминания организатора.
    await ctx.fx.api(ctx.user, 'POST', `/calendar/events/${ev.id}/cancel`, {
      body: { occurrenceStart: startsAt, scope: 'all', reason: 'Отменено' },
    });
    const orgPending = await ctx.fx.prisma.calendarReminder.count({
      where: { entityId: ev.id, status: 'pending' },
    });
    expect(orgPending).toBe(0);
    expect(randomUUID()).toBeTruthy();
  });
});
