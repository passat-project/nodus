import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ErrorCode, createResourceBookingResponseSchema } from '@nodus/contracts';

import {
  runTag,
  setupCalendarFixture,
  type CalendarTestFixture,
} from './calendar-resources.fixtures.js';

/**
 * Конкурентность и защита от двойного бронирования (#470, Р2/Р3):
 * - гонки `Promise.all` на `quantity = 1` и `quantity = 5`;
 * - встречные парные брони `[car1 + driver]` vs `[car2 + driver]` без deadlock;
 * - стык полуоткрытых интервалов `[10:00, 11:00)` и `[11:00, 12:00)`;
 * - уменьшение `quantity` с двухфазной переупаковкой слотов и `409 RESOURCE_CAPACITY_IN_USE`.
 */
describe.skipIf(!process.env.DATABASE_URL)(
  'calendar resources: конкурентность и переупаковка пула (integration)',
  () => {
    let cal: CalendarTestFixture;

    beforeAll(async () => {
      cal = await setupCalendarFixture();
    }, 120_000);

    afterAll(async () => {
      await cal?.cleanup();
    });

    it('quantity=1: из 5 параллельных броней проходит ровно 1, остальные получают 409', async () => {
      const type = await cal.createType({ name: runTag('Комнаты') });
      const room = await cal.createResource(cal.admin, { typeId: type.id, name: 'Зал А' });

      const startsAt = '2032-05-10T07:00:00.000Z';
      const endsAt = '2032-05-10T08:00:00.000Z';

      const responses = await Promise.all(
        Array.from({ length: 5 }, (_, i) =>
          cal.fx.api(cal.user, 'POST', '/resources/bookings', {
            body: {
              selection: { mode: 'resource', resourceId: room.id },
              startsAt,
              endsAt,
              title: `Совещание ${i}`,
            },
          }),
        ),
      );

      const statuses = responses.map((r) => r.status).sort();
      expect(statuses).toEqual([201, 409, 409, 409, 409]);

      // Стык полуоткрытого интервала [08:00, 09:00) сразу после [07:00, 08:00) разрешён!
      const touching = await cal.fx.api(cal.user, 'POST', '/resources/bookings', {
        body: {
          selection: { mode: 'resource', resourceId: room.id },
          startsAt: '2032-05-10T08:00:00.000Z',
          endsAt: '2032-05-10T09:00:00.000Z',
          title: 'Стык без зазора',
        },
      });
      expect(touching.status).toBe(201);
    });

    it('quantity=5: 6 параллельных броней → ровно 5 успешных на слотах 0..4 и 1 конфликт 409', async () => {
      const type = await cal.createType({
        name: runTag('Инвентарь'),
        allowQuantityPool: true,
        allowOpenEnded: true,
      });
      const heater = await cal.createResource(cal.admin, {
        typeId: type.id,
        name: 'Обогреватель',
        quantity: 5,
      });

      const responses = await Promise.all(
        Array.from({ length: 6 }, (_, i) =>
          cal.fx.api(cal.user, 'POST', '/resources/bookings', {
            body: {
              selection: { mode: 'resource', resourceId: heater.id },
              startsAt: '2032-06-01T06:00:00.000Z',
              endsAt: null,
              title: `Объект ${i}`,
            },
          }),
        ),
      );

      const created = responses.filter((r) => r.status === 201);
      const conflicts = responses.filter((r) => r.status === 409);
      expect(created).toHaveLength(5);
      expect(conflicts).toHaveLength(1);

      const slots = (await Promise.all(created.map((r) => r.json())))
        .map((d) => createResourceBookingResponseSchema.parse(d).booking.slotIndex)
        .sort((a, b) => a - b);
      expect(slots).toEqual([0, 1, 2, 3, 4]);
    });

    it('встречные парные брони [car1+driver] и [car2+driver]: без deadlock, ровно 1 побеждает', async () => {
      const driverType = await cal.createType({ name: runTag('Водители') });
      const carType = await cal.createType({
        name: runTag('Авто'),
        linkedResourceTypeId: driverType.id,
        linkedResourceOptional: true,
      });
      const driverRes = await cal.createResource(cal.admin, {
        typeId: driverType.id,
        name: 'Водитель Петров',
        ownerUserId: cal.driver.id,
      });
      const car1 = await cal.createResource(cal.admin, { typeId: carType.id, name: 'Авто 1' });
      const car2 = await cal.createResource(cal.admin, { typeId: carType.id, name: 'Авто 2' });

      const startsAt = '2032-05-12T07:00:00.000Z';
      const endsAt = '2032-05-12T09:00:00.000Z';

      const [r1, r2] = await Promise.all([
        cal.fx.api(cal.user, 'POST', '/resources/bookings', {
          body: {
            selection: { mode: 'resource', resourceId: car1.id },
            startsAt,
            endsAt,
            withLinked: true,
            linkedResourceId: driverRes.id,
            title: 'Поездка 1',
          },
        }),
        cal.fx.api(cal.aho, 'POST', '/resources/bookings', {
          body: {
            selection: { mode: 'resource', resourceId: car2.id },
            startsAt,
            endsAt,
            withLinked: true,
            linkedResourceId: driverRes.id,
            title: 'Поездка 2',
          },
        }),
      ]);

      expect([r1.status, r2.status].sort()).toEqual([201, 409]);
    });

    it('уменьшение quantity переупаковывает слоты и возвращает 409 при превышении пика', async () => {
      const type = await cal.createType({ name: runTag('Пул'), allowQuantityPool: true });
      const pool = await cal.createResource(cal.admin, {
        typeId: type.id,
        name: 'Генератор',
        quantity: 3,
      });

      // Занимаем 3 слота одновременно, затем отменяем слот 0 — активны остаются слоты 1 и 2.
      const b0 = await cal.createBooking(cal.user, {
        selection: { mode: 'resource', resourceId: pool.id },
        startsAt: '2032-07-01T06:00:00.000Z',
        endsAt: '2032-07-01T12:00:00.000Z',
        title: 'Слот 0',
      });
      await cal.createBooking(cal.user, {
        selection: { mode: 'resource', resourceId: pool.id },
        startsAt: '2032-07-01T06:00:00.000Z',
        endsAt: '2032-07-01T12:00:00.000Z',
        title: 'Слот 1',
      });
      await cal.createBooking(cal.user, {
        selection: { mode: 'resource', resourceId: pool.id },
        startsAt: '2032-07-01T06:00:00.000Z',
        endsAt: '2032-07-01T12:00:00.000Z',
        title: 'Слот 2',
      });

      // При пике = 3 уменьшить до 2 нельзя → 409 RESOURCE_CAPACITY_IN_USE.
      const failShrink = await cal.fx.api(cal.admin, 'PATCH', `/resources/${pool.id}`, {
        body: { quantity: 2 },
      });
      expect(failShrink.status).toBe(409);
      expect((await cal.errorOf(failShrink)).code).toBe(ErrorCode.RESOURCE_CAPACITY_IN_USE);

      // Отменяем слот 0: пик становится 2 (на слотах 1 и 2) → переупаковка в 0 и 1 проходит!
      const cancelRes = await cal.fx.api(
        cal.user,
        'POST',
        `/resources/bookings/${b0.booking.id}/cancel`,
        { body: {} },
      );
      expect(cancelRes.status).toBe(200);

      const okShrink = await cal.fx.api(cal.admin, 'PATCH', `/resources/${pool.id}`, {
        body: { quantity: 2 },
      });
      expect(okShrink.status, await okShrink.clone().text()).toBe(200);
    });
  },
);
