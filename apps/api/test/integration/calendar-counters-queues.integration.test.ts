import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  calendarCountersSchema,
  calendarInvitationsResponseSchema,
  meetingSchema,
  resourceApprovalRequestsResponseSchema,
} from '@nodus/contracts';

import {
  runTag,
  setupCalendarFixture,
  type CalendarTestFixture,
} from './calendar-resources.fixtures.js';

/**
 * Интеграционный тест окон «Приглашения» и «Заявки на ресурсы» + счётчиков модуля Календарь (#1495):
 * - приглашение через 5 дней → серый счётчик; в пределах 1 раб. дня → красный;
 * - повторяющаяся серия = 1 приглашение; событие компании не попадает в «Приглашения»;
 * - ответ RSVP мгновенно убирает строку и обновляет счётчик;
 * - ответственный за ресурс видит pending-заявку в `/resources/approval-requests` и счётчике `requests`,
 *   сотрудник без прав согласования получает `canReview: false` и пустой список.
 */
describe('Calendar counters, invitations & resource approval requests (#1495)', () => {
  let ctx: CalendarTestFixture;
  let approvalTypeId: string;
  const createdEventIds: string[] = [];

  beforeAll(async () => {
    ctx = await setupCalendarFixture();
    const approvalType = await ctx.createType({
      name: runTag('АвтоСоглас1495'),
      icon: 'Car',
      color: 'amber',
      defaultScale: 'day',
      allowOpenEnded: false,
      allowQuantityPool: false,
      requiresApproval: true,
      linkedResourceTypeId: null,
      linkedResourceOptional: true,
      access: {
        book: { mode: 'all' },
        manageResources: { mode: 'restricted', roleIds: [], departmentIds: [], userIds: [] },
      },
    });
    approvalTypeId = approvalType.id;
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

  it('считает приглашения (1 на серию, без событий компании), различает серый/красный и гасит после RSVP', async () => {
    const now = Date.now();
    // 1. Обычное приглашение через 6 дней → серый (normal).
    const farStart = new Date(now + 6 * 86_400_000).toISOString();
    const farEnd = new Date(now + 6 * 86_400_000 + 3_600_000).toISOString();
    const farRes = await ctx.fx.api(ctx.user, 'POST', '/calendar/events', {
      body: {
        title: 'Дальняя встреча #1495',
        description: null,
        startsAt: farStart,
        endsAt: farEnd,
        allDay: false,
        recurrence: null,
        isCompanyEvent: false,
        visibility: 'default',
        reminderMinutes: [],
        attendeeIds: [ctx.driver.id],
        resources: [],
      },
    });
    expect(farRes.status).toBe(201);
    const farEv = meetingSchema.parse(await farRes.json());
    createdEventIds.push(farEv.id);

    // 2. Событие компании — не должно попадать в «Приглашения» и счётчик.
    const companyRes = await ctx.fx.api(ctx.admin, 'POST', '/calendar/events', {
      body: {
        title: 'Собрание компании #1495',
        description: null,
        startsAt: new Date(now + 2 * 3_600_000).toISOString(),
        endsAt: new Date(now + 3 * 3_600_000).toISOString(),
        allDay: false,
        recurrence: null,
        isCompanyEvent: true,
        visibility: 'default',
        reminderMinutes: [],
        attendeeIds: [ctx.driver.id],
        resources: [],
      },
    });
    expect(companyRes.status).toBe(201);
    const companyEv = meetingSchema.parse(await companyRes.json());
    createdEventIds.push(companyEv.id);

    const c1Res = await ctx.fx.api(ctx.driver, 'GET', '/calendar/counters');
    expect(c1Res.status).toBe(200);
    const c1 = calendarCountersSchema.parse(await c1Res.json());
    expect(c1.invitations).toEqual({ urgent: 0, important: 0, normal: 1, quiet: 0 });
    expect(c1.canReviewRequests).toBe(false);

    // 3. Повторяющаяся серия (5 дней, ближайшее через 2 ч) → +1 красный (important), ровно 1 строка.
    const soonStart = new Date(now + 2 * 3_600_000).toISOString();
    const soonEnd = new Date(now + 3 * 3_600_000).toISOString();
    const seriesRes = await ctx.fx.api(ctx.user, 'POST', '/calendar/events', {
      body: {
        title: 'Срочная серия #1495',
        description: null,
        startsAt: soonStart,
        endsAt: soonEnd,
        allDay: false,
        recurrence: { frequency: 'daily', interval: 1, count: 5 },
        isCompanyEvent: false,
        visibility: 'default',
        reminderMinutes: [],
        attendeeIds: [ctx.driver.id],
        resources: [],
      },
    });
    expect(seriesRes.status).toBe(201);
    const seriesEv = meetingSchema.parse(await seriesRes.json());
    createdEventIds.push(seriesEv.id);

    const c2 = calendarCountersSchema.parse(
      await (await ctx.fx.api(ctx.driver, 'GET', '/calendar/counters')).json(),
    );
    expect(c2.invitations).toEqual({ urgent: 0, important: 1, normal: 1, quiet: 0 });

    const invList = calendarInvitationsResponseSchema.parse(
      await (await ctx.fx.api(ctx.driver, 'GET', '/calendar/invitations')).json(),
    );
    expect(invList.items).toHaveLength(2);
    expect(invList.items[0]).toMatchObject({
      eventId: seriesEv.id,
      repeating: true,
      urgent: true,
    });
    expect(invList.items[1]).toMatchObject({
      eventId: farEv.id,
      repeating: false,
      urgent: false,
    });

    // Ответ RSVP на серию (`scope: 'all'`) и дальнюю встречу гасит счётчик до 0.
    expect(
      (
        await ctx.fx.api(ctx.driver, 'POST', `/calendar/events/${seriesEv.id}/rsvp`, {
          body: { occurrenceStart: seriesEv.occurrenceStart, scope: 'all', status: 'accepted' },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await ctx.fx.api(ctx.driver, 'POST', `/calendar/events/${farEv.id}/rsvp`, {
          body: { occurrenceStart: farEv.occurrenceStart, scope: 'all', status: 'tentative' },
        })
      ).status,
    ).toBe(200);

    const c3 = calendarCountersSchema.parse(
      await (await ctx.fx.api(ctx.driver, 'GET', '/calendar/counters')).json(),
    );
    expect(c3.invitations).toEqual({ urgent: 0, important: 0, normal: 0, quiet: 0 });
  });

  it('отдаёт заявки на ресурсы ответственному и скрывает от обычного сотрудника', async () => {
    const car = await ctx.createResource(ctx.admin, {
      typeId: approvalTypeId,
      name: runTag('Авто1495'),
      quantity: 1,
      ownerUserId: ctx.aho.id,
    });

    const now = Date.now();
    const bookRes = await ctx.fx.api(ctx.user, 'POST', '/resources/bookings', {
      body: {
        selection: { mode: 'resource', resourceId: car.id },
        startsAt: new Date(now + 2 * 3_600_000).toISOString(),
        endsAt: new Date(now + 4 * 3_600_000).toISOString(),
        title: 'Выезд на объект #1495',
      },
    });
    expect(bookRes.status, await bookRes.clone().text()).toBe(201);
    const created = (await bookRes.json()) as { booking: { id: string; status: string } };
    expect(created.booking.status).toBe('pending');

    // Обычный сотрудник без прав согласования не видит заявок.
    const regularReqs = resourceApprovalRequestsResponseSchema.parse(
      await (await ctx.fx.api(ctx.user, 'GET', '/resources/approval-requests')).json(),
    );
    expect(regularReqs).toEqual({ items: [], canReview: false });

    // Ответственный (ctx.aho) видит заявку в очереди и в красном счётчике (≤ 1 раб. дня).
    const ahoCounters = calendarCountersSchema.parse(
      await (await ctx.fx.api(ctx.aho, 'GET', '/calendar/counters')).json(),
    );
    expect(ahoCounters.canReviewRequests).toBe(true);
    expect(ahoCounters.requests.important).toBeGreaterThanOrEqual(1);

    const ahoReqs = resourceApprovalRequestsResponseSchema.parse(
      await (await ctx.fx.api(ctx.aho, 'GET', '/resources/approval-requests')).json(),
    );
    expect(ahoReqs.canReview).toBe(true);
    const mine = ahoReqs.items.find((i) => i.booking.id === created.booking.id);
    expect(mine).toBeDefined();
    expect(mine!.urgent).toBe(true);

    // Одобрение заявки убирает её из очереди и уменьшает счётчик.
    const approveRes = await ctx.fx.api(
      ctx.aho,
      'POST',
      `/resources/bookings/${created.booking.id}/decide`,
      { body: { decision: 'approve' } },
    );
    expect(approveRes.status).toBe(200);

    const ahoReqsAfter = resourceApprovalRequestsResponseSchema.parse(
      await (await ctx.fx.api(ctx.aho, 'GET', '/resources/approval-requests')).json(),
    );
    expect(ahoReqsAfter.items.some((i) => i.booking.id === created.booking.id)).toBe(false);
  });
});
