import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { ResourceTypesRepository } from '../../src/modules/calendar/resource-types/resource-types.repository.js';
import {
  runTag,
  setupCalendarFixture,
  type CalendarTestFixture,
} from './calendar-resources.fixtures.js';

/**
 * Интеграционные регрессии на PostgreSQL для серверной части календаря и ресурсов (Part of #1715):
 * - PATCH { withLinked: false } пересчитывает requiresApproval и уведомляет снятого владельца;
 * - hideDetails=true синхронизируется на отменённые дочерние брони без раскрытия деталей;
 * - PATCH scope=all сохраняет приватную бронь исключения дня и не ломает событие компании с >30 RSVP;
 * - CHECK resources_archived_status_check, запрет PATCH архивного ресурса/типа,
 *   запрет архивации типа со входящими ссылками и сохранение не-полевых слотов в removeFieldFromForms.
 */
describe('Calendar & Resources Wave 10B PostgreSQL regressions', () => {
  let ctx: CalendarTestFixture;
  let driverTypeId: string;
  let carTypeId: string;
  let roomTypeId: string;
  let driverResId: string;
  let carResId: string;
  let roomResId: string;
  const createdEventIds: string[] = [];

  beforeAll(async () => {
    ctx = await setupCalendarFixture();
    const openAccess = {
      book: { mode: 'all' as const },
      manageResources: { mode: 'restricted' as const, roleIds: [], departmentIds: [], userIds: [] },
    };
    const drvType = await ctx.createType({
      name: runTag('Водители10B'),
      icon: 'User',
      color: 'amber',
      defaultScale: 'day',
      allowOpenEnded: false,
      allowQuantityPool: false,
      requiresApproval: false,
      linkedResourceTypeId: null,
      linkedResourceOptional: true,
      access: openAccess,
    });
    driverTypeId = drvType.id;

    const carType = await ctx.createType({
      name: runTag('Авто10B'),
      icon: 'Car',
      color: 'blue',
      defaultScale: 'day',
      allowOpenEnded: false,
      allowQuantityPool: false,
      requiresApproval: true,
      linkedResourceTypeId: driverTypeId,
      linkedResourceOptional: true,
      access: openAccess,
    });
    carTypeId = carType.id;

    const roomType = await ctx.createType({
      name: runTag('Залы10B'),
      icon: 'DoorOpen',
      color: 'indigo',
      defaultScale: 'day',
      allowOpenEnded: false,
      allowQuantityPool: false,
      requiresApproval: false,
      linkedResourceTypeId: null,
      linkedResourceOptional: true,
      access: openAccess,
    });
    roomTypeId = roomType.id;

    const drv = await ctx.createResource(ctx.admin, {
      typeId: driverTypeId,
      name: runTag('Водитель'),
      ownerUserId: ctx.driver.id,
    });
    driverResId = drv.id;

    const car = await ctx.createResource(ctx.admin, {
      typeId: carTypeId,
      name: runTag('Авто'),
      ownerUserId: ctx.admin.id,
    });
    carResId = car.id;

    const room = await ctx.createResource(ctx.admin, {
      typeId: roomTypeId,
      name: runTag('Зал'),
    });
    roomResId = room.id;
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

  it('PATCH { withLinked: false } сбрасывает confirmed в pending и hideDetails=true скрывает ранее отменённую дочернюю бронь', async () => {
    const start = '2031-03-10T09:00:00.000Z';
    const end = '2031-03-10T11:00:00.000Z';
    const created = await ctx.createBooking(ctx.user, {
      selection: { mode: 'resource', resourceId: carResId },
      startsAt: start,
      endsAt: end,
      title: 'Секретный маршрут',
      comment: 'Особый комментарий',
      withLinked: true,
      linkedResourceId: driverResId,
      hideDetails: false,
    });
    const bookingId = created.booking.id;
    const childId = created.booking.linkedChildBooking!.id;

    // Администратор подтверждает бронь (confirmed).
    const approve = await ctx.fx.api(ctx.admin, 'POST', `/resources/bookings/${bookingId}/decide`, {
      body: { decision: 'approve' },
    });
    expect(approve.status).toBe(200);
    const approveBody = (await approve.json()) as { status: string };
    expect(approveBody.status).toBe('confirmed');

    // Держатель снимает водителя: статус подтверждённой брони авто с requiresApproval сбрасывается в pending.
    const detach = await ctx.fx.api(ctx.user, 'PATCH', `/resources/bookings/${bookingId}`, {
      body: { withLinked: false },
    });
    expect(detach.status).toBe(200);
    const detachBody = (await detach.json()) as { status: string };
    expect(detachBody.status).toBe('pending');

    // Держатель включает hideDetails=true на родителе — отменённая дочерняя бронь также скрывается для постороннего.
    const hide = await ctx.fx.api(ctx.user, 'PATCH', `/resources/bookings/${bookingId}`, {
      body: { hideDetails: true },
    });
    expect(hide.status).toBe(200);

    const otherView = await ctx.fx.api(
      ctx.aho,
      'GET',
      `/resources/bookings?from=2031-03-10T00:00:00.000Z&to=2031-03-11T00:00:00.000Z&includeCancelled=true`,
    );
    expect(otherView.status).toBe(200);
    const otherBody = (await otherView.json()) as {
      items: Array<{ id: string; detailsHidden: boolean; title: string | null }>;
    };
    const childDto = otherBody.items.find((b) => b.id === childId);
    expect(childDto).toBeDefined();
    expect(childDto!.detailsHidden).toBe(true);
    expect(childDto!.title).toBeNull();
  });

  it('PATCH scope=all сохраняет hideDetails приватного вхождения и редактирует событие компании с >30 RSVP', async () => {
    const day1 = '2031-04-07T09:00:00.000Z';
    const day1End = '2031-04-07T10:00:00.000Z';
    const day2 = '2031-04-08T09:00:00.000Z';
    const day2End = '2031-04-08T10:00:00.000Z';

    const createSeries = await ctx.fx.api(ctx.user, 'POST', '/calendar/events', {
      body: {
        title: 'Рабочая серия',
        description: 'Описание',
        startsAt: day1,
        endsAt: day1End,
        allDay: false,
        recurrence: { frequency: 'daily', interval: 1, count: 2 },
        isCompanyEvent: false,
        visibility: 'default',
        reminderMinutes: [],
        attendeeIds: [ctx.aho.id],
        resources: [
          { resourceId: roomResId, withLinked: false, linkedResourceId: null, customFields: {} },
        ],
      },
    });
    expect(createSeries.status).toBe(201);
    const seriesBody = (await createSeries.json()) as { id: string };
    const seriesId = seriesBody.id;
    createdEventIds.push(seriesId);

    // День 2 переводим в приватное исключение (scope: 'this').
    const privDay2 = await ctx.fx.api(ctx.user, 'PATCH', `/calendar/events/${seriesId}`, {
      body: {
        occurrenceStart: day2,
        scope: 'this',
        visibility: 'private',
        title: 'Личный день 2',
        startsAt: day2,
        endsAt: day2End,
      },
    });
    expect(privDay2.status).toBe(200);

    // Меняем заголовок всей серии (scope: 'all') — бронь дня 2 обязана сохранить hideDetails: true.
    const patchAll = await ctx.fx.api(ctx.user, 'PATCH', `/calendar/events/${seriesId}`, {
      body: {
        occurrenceStart: day1,
        scope: 'all',
        title: 'Обновлённая серия',
      },
    });
    expect(patchAll.status).toBe(200);
    const day2Booking = await ctx.fx.prisma.resourceBooking.findFirst({
      where: {
        eventId: seriesId,
        eventOccurrenceStart: new Date(day2),
        status: { in: ['pending', 'confirmed'] },
      },
    });
    expect(day2Booking).not.toBeNull();
    expect(day2Booking!.hideDetails).toBe(true);

    // Событие компании с 31 RSVP-откликами в БД должно редактироваться без 422.
    const companyCreate = await ctx.fx.api(ctx.admin, 'POST', '/calendar/events', {
      body: {
        title: 'Общее собрание 10B',
        description: null,
        startsAt: '2031-04-15T09:00:00.000Z',
        endsAt: '2031-04-15T10:00:00.000Z',
        allDay: false,
        recurrence: null,
        isCompanyEvent: true,
        visibility: 'default',
        reminderMinutes: [],
        attendeeIds: [],
        resources: [],
      },
    });
    expect(companyCreate.status).toBe(201);
    const companyBody = (await companyCreate.json()) as { id: string };
    const companyEventId = companyBody.id;
    createdEventIds.push(companyEventId);

    const extraUsers = await ctx.fx.prisma.user.findMany({
      where: { id: { not: ctx.admin.id }, status: 'active' },
      select: { id: true },
      take: 32,
    });
    expect(extraUsers.length).toBeGreaterThanOrEqual(31);
    await ctx.fx.prisma.calendarEventAttendee.createMany({
      data: extraUsers.map((u) => ({
        eventId: companyEventId,
        userId: u.id,
        rsvpStatus: 'accepted',
      })),
      skipDuplicates: true,
    });

    const companyPatch = await ctx.fx.api(
      ctx.admin,
      'PATCH',
      `/calendar/events/${companyEventId}`,
      {
        body: {
          occurrenceStart: '2031-04-15T09:00:00.000Z',
          scope: 'all',
          description: 'Обновлённая повестка',
        },
      },
    );
    expect(companyPatch.status).toBe(200);
    const countAfter = await ctx.fx.prisma.calendarEventAttendee.count({
      where: { eventId: companyEventId },
    });
    expect(countAfter).toBeGreaterThanOrEqual(32);
  });

  it('проверяет CHECK resources_archived_status_check, запрет PATCH архивного ресурса/типа, входящие ссылки типа и removeFieldFromForms', async () => {
    // Архивируем водителя и проверяем запрет PATCH архивного ресурса + SQL CHECK.
    const archiveRes = await ctx.fx.api(ctx.admin, 'POST', `/resources/${driverResId}/archive`, {
      body: { cancelFutureBookings: true },
    });
    expect(archiveRes.status).toBe(200);

    const patchArchived = await ctx.fx.api(ctx.admin, 'PATCH', `/resources/${driverResId}`, {
      body: { status: 'available' },
    });
    expect(patchArchived.status).toBe(409);

    await expect(
      ctx.fx.prisma.$executeRaw`
        UPDATE "resources" SET "status" = 'available' WHERE "id" = ${driverResId}::uuid
      `,
    ).rejects.toThrow(/resources_archived_status_check/);

    // Нельзя архивировать тип «Водители», пока активный тип «Авто» ссылается на него через linkedResourceTypeId.
    const archiveLinkedType = await ctx.fx.api(
      ctx.admin,
      'POST',
      `/resources/types/${driverTypeId}/archive`,
      {},
    );
    expect(archiveLinkedType.status).toBe(409);
    const errBody = await ctx.errorOf(archiveLinkedType);
    expect(errBody.code).toBe(ErrorCode.RESOURCE_TYPE_IN_USE);

    // Атомарная очистка removeFieldFromForms сохраняет не-полевые элементы формы (разделитель/подсказка).
    const fieldId = randomUUID();
    const keepFieldId = randomUUID();
    await ctx.fx.prisma.resourceType.update({
      where: { id: roomTypeId },
      data: {
        formJson: {
          fields: [
            { kind: 'heading', id: 'h-1', text: 'Раздел' },
            { fieldId, state: 'required' },
            { fieldId: keepFieldId, state: 'optional' },
          ],
        },
      },
    });
    const typesRepo = ctx.fx.app.get(ResourceTypesRepository);
    const touched = await ctx.fx.prisma.$transaction((tx) =>
      typesRepo.removeFieldFromForms(fieldId, [roomTypeId], tx),
    );
    expect(touched).toEqual([roomTypeId]);
    const refreshed = await ctx.fx.prisma.resourceType.findUniqueOrThrow({
      where: { id: roomTypeId },
      select: { formJson: true },
    });
    const fields = (refreshed.formJson as { fields: Array<Record<string, unknown>> }).fields;
    expect(fields).toEqual([
      { kind: 'heading', id: 'h-1', text: 'Раздел' },
      { fieldId: keepFieldId, state: 'optional' },
    ]);
  });
});
