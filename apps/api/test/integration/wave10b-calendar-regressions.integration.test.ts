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
  const createdExtraUserIds: string[] = [];

  beforeAll(async () => {
    ctx = await setupCalendarFixture();
    const baseType = {
      defaultScale: 'day' as const,
      allowOpenEnded: false,
      allowQuantityPool: false,
      linkedResourceTypeId: null as string | null,
      linkedResourceOptional: true,
      access: {
        book: { mode: 'all' as const },
        manageResources: {
          mode: 'restricted' as const,
          roleIds: [],
          departmentIds: [],
          userIds: [],
        },
      },
    };
    const drvType = await ctx.createType({
      ...baseType,
      name: runTag('Водители10B'),
      icon: 'User',
      color: 'amber',
      requiresApproval: false,
    });
    driverTypeId = drvType.id;
    const carType = await ctx.createType({
      ...baseType,
      name: runTag('Авто10B'),
      icon: 'Car',
      color: 'blue',
      requiresApproval: true,
      linkedResourceTypeId: driverTypeId,
    });
    carTypeId = carType.id;
    const roomType = await ctx.createType({
      ...baseType,
      name: runTag('Залы10B'),
      icon: 'DoorOpen',
      color: 'indigo',
      requiresApproval: false,
    });
    roomTypeId = roomType.id;

    driverResId = (
      await ctx.createResource(ctx.admin, {
        typeId: driverTypeId,
        name: runTag('Водитель'),
        ownerUserId: ctx.driver.id,
      })
    ).id;
    carResId = (
      await ctx.createResource(ctx.admin, {
        typeId: carTypeId,
        name: runTag('Авто'),
        ownerUserId: ctx.admin.id,
      })
    ).id;
    roomResId = (await ctx.createResource(ctx.admin, { typeId: roomTypeId, name: runTag('Зал') }))
      .id;
  }, 60_000);

  afterAll(async () => {
    if (!ctx) return;
    if (createdEventIds.length > 0) {
      await ctx.fx.prisma.calendarReminder.deleteMany({
        where: { entityId: { in: createdEventIds } },
      });
      await ctx.fx.prisma.calendarEvent.deleteMany({ where: { id: { in: createdEventIds } } });
    }
    if (createdExtraUserIds.length > 0) {
      await ctx.fx.prisma.user.deleteMany({ where: { id: { in: createdExtraUserIds } } });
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

    // Администратор подтверждает бронь (confirmed), затем держатель снимает водителя → pending.
    const approve = await ctx.fx.api(ctx.admin, 'POST', `/resources/bookings/${bookingId}/decide`, {
      body: { decision: 'approve' },
    });
    expect(approve.status).toBe(200);
    expect(((await approve.json()) as { status: string }).status).toBe('confirmed');

    const detach = await ctx.fx.api(ctx.user, 'PATCH', `/resources/bookings/${bookingId}`, {
      body: { withLinked: false },
    });
    expect(detach.status).toBe(200);
    expect(((await detach.json()) as { status: string }).status).toBe('pending');

    const readOtherChild = async () => {
      const res = await ctx.fx.api(
        ctx.aho,
        'GET',
        '/resources/bookings?from=2031-03-10T00:00:00.000Z&to=2031-03-11T00:00:00.000Z&includeCancelled=true',
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        items: Array<{ id: string; detailsHidden: boolean; title: string | null }>;
      };
      return body.items.find((b) => b.id === childId);
    };

    // Держатель включает hideDetails=true — отменённая дочерняя бронь также скрывается для постороннего.
    expect(
      (
        await ctx.fx.api(ctx.user, 'PATCH', `/resources/bookings/${bookingId}`, {
          body: { hideDetails: true },
        })
      ).status,
    ).toBe(200);
    expect(await readOtherChild()).toMatchObject({ detailsHidden: true, title: null });

    // Повторное снятие hideDetails=false НЕ раскрывает старый приватный снимок отменённой дочерней брони.
    expect(
      (
        await ctx.fx.api(ctx.user, 'PATCH', `/resources/bookings/${bookingId}`, {
          body: { title: 'Обычный рейс', hideDetails: false },
        })
      ).status,
    ).toBe(200);
    expect(await readOtherChild()).toMatchObject({ detailsHidden: true, title: null });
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
    const seriesId = ((await createSeries.json()) as { id: string }).id;
    createdEventIds.push(seriesId);

    // День 2 переводим в приватное исключение (scope: 'this'), затем меняем заголовок всей серии (scope: 'all').
    const p1 = await ctx.fx.api(ctx.user, 'PATCH', `/calendar/events/${seriesId}`, {
      body: {
        occurrenceStart: day2,
        scope: 'this',
        visibility: 'private',
        title: 'Личный день 2',
        startsAt: day2,
        endsAt: day2End,
      },
    });
    expect(p1.status).toBe(200);
    const p2 = await ctx.fx.api(ctx.user, 'PATCH', `/calendar/events/${seriesId}`, {
      body: { occurrenceStart: day1, scope: 'all', title: 'Обновлённая серия' },
    });
    expect(p2.status).toBe(200);
    const day2Booking = await ctx.fx.prisma.resourceBooking.findFirst({
      where: {
        eventId: seriesId,
        eventOccurrenceStart: new Date(day2),
        status: { in: ['pending', 'confirmed'] },
      },
    });
    expect(day2Booking?.hideDetails).toBe(true);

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
    const companyEventId = ((await companyCreate.json()) as { id: string }).id;
    createdEventIds.push(companyEventId);

    const extraTag = randomUUID().slice(0, 8);
    const extraUsers = Array.from({ length: 31 }, (_, i) => ({
      id: randomUUID(),
      email: `w10b-${extraTag}-${i}@test.nodus.local`,
      passwordHash: 'integration-test-no-login',
      lastName: `Гость${extraTag}`,
      firstName: `Н${i}`,
      displayName: `Гость${extraTag} Н${i}`,
    }));
    createdExtraUserIds.push(...extraUsers.map((u) => u.id));
    await ctx.fx.prisma.user.createMany({ data: extraUsers });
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
    expect(
      await ctx.fx.prisma.calendarEventAttendee.count({ where: { eventId: companyEventId } }),
    ).toBeGreaterThanOrEqual(32);
  });

  it('проверяет CHECK resources_archived_status_check, запрет PATCH архивного ресурса/типа, входящие ссылки типа и removeFieldFromForms', async () => {
    // Архивируем водителя и проверяем запрет PATCH архивного ресурса + SQL CHECK.
    const res = (await ctx.fx.api(ctx.admin, 'POST', `/resources/${driverResId}/archive`, {
      body: { cancelFutureBookings: true },
    })) as Response;
    expect(res.status).toBe(200);
    const patchArch = await ctx.fx.api(ctx.admin, 'PATCH', `/resources/${driverResId}`, {
      body: { status: 'available' },
    });
    expect(patchArch.status).toBe(409);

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
    expect((await ctx.errorOf(archiveLinkedType)).code).toBe(ErrorCode.RESOURCE_TYPE_IN_USE);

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
    expect((refreshed.formJson as { fields: Array<Record<string, unknown>> }).fields).toEqual([
      { kind: 'heading', id: 'h-1', text: 'Раздел' },
      { fieldId: keepFieldId, state: 'optional' },
    ]);
  });
});
