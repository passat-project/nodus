import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ErrorCode, resourceBookingSchema } from '@nodus/contracts';

import {
  runTag,
  setupCalendarFixture,
  type CalendarTestFixture,
} from './calendar-resources.fixtures.js';

/**
 * Парные бронирования «Автомобиль + Водитель» и жизненный цикл дочерней брони (#470, Р3).
 */
describe.skipIf(!process.env.DATABASE_URL)(
  'calendar resources: парная бронь «Авто + Водитель» и запрет правки дочерней (integration)',
  () => {
    let cal: CalendarTestFixture;

    beforeAll(async () => {
      cal = await setupCalendarFixture();
    }, 120_000);

    afterAll(async () => {
      await cal?.cleanup();
    });

    it('создаёт пару (вкл. any_in_type), зеркалит перенос/отмену и запрещает мутацию дочерней', async () => {
      const driverType = await cal.createType({ name: runTag('Водители') });
      const carType = await cal.createType({
        name: runTag('Авто'),
        linkedResourceTypeId: driverType.id,
        linkedResourceOptional: false,
      });
      const driver = await cal.createResource(cal.admin, {
        typeId: driverType.id,
        name: 'Водитель Иван',
        ownerUserId: cal.driver.id,
      });
      const car = await cal.createResource(cal.admin, {
        typeId: carType.id,
        name: 'Škoda Octavia',
      });

      // Обязательный связанный ресурс (`linkedResourceOptional: false`): без `withLinked` → 400.
      const missingLinked = await cal.fx.api(cal.user, 'POST', '/resources/bookings', {
        body: {
          selection: { mode: 'resource', resourceId: car.id },
          startsAt: '2032-08-01T07:00:00.000Z',
          endsAt: '2032-08-01T09:00:00.000Z',
          withLinked: false,
          title: 'Без водителя',
        },
      });
      expect(missingLinked.status).toBe(400);

      // Режим `any_in_type` + `withLinked: true` подбирает свободную пару атомарно.
      const created = await cal.createBooking(cal.user, {
        selection: { mode: 'any_in_type', typeId: carType.id },
        startsAt: '2032-08-01T07:00:00.000Z',
        endsAt: '2032-08-01T09:00:00.000Z',
        withLinked: true,
        title: 'Выезд на стройплощадку',
      });
      expect(created.booking.resourceId).toBe(car.id);
      const childId = created.booking.linkedChildBooking?.id;
      expect(childId).toBeTruthy();
      expect(created.booking.linkedChildBooking?.resourceId).toBe(driver.id);

      // Проверка доступности при редактировании парной брони исключает и дочернюю бронь водителя.
      const availSelf = await cal.fx.api(cal.user, 'POST', '/resources/availability', {
        body: {
          selection: { mode: 'resource', resourceId: car.id },
          startsAt: '2032-08-01T07:00:00.000Z',
          endsAt: '2032-08-01T09:00:00.000Z',
          withLinked: true,
          linkedResourceId: driver.id,
          excludeBookingId: created.booking.id,
        },
      });
      expect(availSelf.status).toBe(200);
      expect(((await availSelf.json()) as { available: boolean }).available).toBe(true);

      // Прямая правка или отмена дочерней брони запрещены → 409 RESOURCE_LINKED_BOOKING_MANAGED_BY_PARENT.
      const patchChild = await cal.fx.api(cal.admin, 'PATCH', `/resources/bookings/${childId}`, {
        body: { title: 'Попытка' },
      });
      expect(patchChild.status).toBe(409);
      expect((await cal.errorOf(patchChild)).code).toBe(
        ErrorCode.RESOURCE_LINKED_BOOKING_MANAGED_BY_PARENT,
      );

      const cancelChild = await cal.fx.api(
        cal.admin,
        'POST',
        `/resources/bookings/${childId}/cancel`,
        { body: {} },
      );
      expect(cancelChild.status).toBe(409);
      expect((await cal.errorOf(cancelChild)).code).toBe(
        ErrorCode.RESOURCE_LINKED_BOOKING_MANAGED_BY_PARENT,
      );

      // Перенос родителя синхронно сдвигает дочернюю бронь водителя.
      const moved = await cal.fx.api(
        cal.user,
        'PATCH',
        `/resources/bookings/${created.booking.id}`,
        {
          body: {
            startsAt: '2032-08-01T10:00:00.000Z',
            endsAt: '2032-08-01T12:00:00.000Z',
          },
        },
      );
      expect(moved.status).toBe(200);
      const childAfterMove = resourceBookingSchema.parse(
        await (await cal.fx.api(cal.driver, 'GET', `/resources/bookings/${childId}`)).json(),
      );
      expect(childAfterMove.startsAt).toBe('2032-08-01T10:00:00.000Z');
      expect(childAfterMove.linkedParentBooking?.id).toBe(created.booking.id);

      // Отмена родителя синхронно отменяет дочернюю бронь водителя.
      const cancelled = await cal.fx.api(
        cal.user,
        'POST',
        `/resources/bookings/${created.booking.id}/cancel`,
        { body: {} },
      );
      expect(cancelled.status).toBe(200);
      const childAfterCancel = resourceBookingSchema.parse(
        await (await cal.fx.api(cal.driver, 'GET', `/resources/bookings/${childId}`)).json(),
      );
      expect(childAfterCancel.status).toBe('cancelled');
    });
  },
);
