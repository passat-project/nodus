import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ErrorCode, listResourceBookingsResponseSchema } from '@nodus/contracts';

import {
  runTag,
  setupCalendarFixture,
  type CalendarTestFixture,
} from './calendar-resources.fixtures.js';

/**
 * Повторяющиеся бронирования ресурсов (#470, Р4):
 * - `conflictPolicy: 'fail'` откатывает всю серию целиком;
 * - `conflictPolicy: 'skip'` пропускает занятую дату и возвращает `skippedDates`;
 * - `PATCH` и `cancel` с `scope: 'following' | 'all'`.
 */
describe.skipIf(!process.env.DATABASE_URL)(
  'calendar resources: серии повторений и scope-операции (integration)',
  () => {
    let cal: CalendarTestFixture;

    beforeAll(async () => {
      cal = await setupCalendarFixture();
    }, 120_000);

    afterAll(async () => {
      await cal?.cleanup();
    });

    it('поддерживает fail/skip при конфликте даты серии и scope=following/all для PATCH и cancel', async () => {
      const type = await cal.createType({ name: runTag('Залы серий') });
      const room = await cal.createResource(cal.admin, { typeId: type.id, name: 'Зал Серий' });

      // Блокируем 2-й день (2033-01-04 07:00–08:00 UTC).
      await cal.createBooking(cal.aho, {
        selection: { mode: 'resource', resourceId: room.id },
        startsAt: '2033-01-04T07:00:00.000Z',
        endsAt: '2033-01-04T08:00:00.000Z',
        title: 'Чужое совещание',
      });

      // Ежедневная серия 3–5 января с `conflictPolicy: 'fail'` → откат и 409.
      const failSeries = await cal.fx.api(cal.user, 'POST', '/resources/bookings', {
        body: {
          selection: { mode: 'resource', resourceId: room.id },
          startsAt: '2033-01-03T07:00:00.000Z',
          endsAt: '2033-01-03T08:00:00.000Z',
          title: 'Дейли',
          recurrence: { frequency: 'daily', interval: 1, until: '2033-01-05T23:59:59.000Z' },
          conflictPolicy: 'fail',
        },
      });
      expect(failSeries.status).toBe(409);
      expect((await cal.errorOf(failSeries)).code).toBe(ErrorCode.RESOURCE_BOOKING_CONFLICT);

      // Та же серия с `conflictPolicy: 'skip'` → создаётся 2 брони (3 и 5 января), 4 января в `skippedDates`.
      const skipped = await cal.createBooking(cal.user, {
        selection: { mode: 'resource', resourceId: room.id },
        startsAt: '2033-01-03T07:00:00.000Z',
        endsAt: '2033-01-03T08:00:00.000Z',
        title: 'Дейли',
        recurrence: { frequency: 'daily', interval: 1, until: '2033-01-05T23:59:59.000Z' },
        conflictPolicy: 'skip',
      });
      expect(skipped.createdCount).toBe(2);
      expect(skipped.skippedDates).toEqual(['2033-01-04T07:00:00.000Z']);
      expect(skipped.booking.seriesId).toBeTruthy();

      // `PATCH` с `scope: 'all'` обновляет тему у всех будущих вхождений серии.
      const patched = await cal.fx.api(
        cal.user,
        'PATCH',
        `/resources/bookings/${skipped.booking.id}`,
        { body: { scope: 'all', title: 'Дейли (обновлено)' } },
      );
      expect(patched.status).toBe(200);

      const listRes = await cal.fx.api(
        cal.user,
        'GET',
        `/resources/bookings?from=2033-01-01T00:00:00.000Z&to=2033-01-10T00:00:00.000Z&resourceId=${room.id}`,
      );
      const list = listResourceBookingsResponseSchema.parse(await listRes.json()).items;
      const seriesItems = list.filter((x) => x.seriesId === skipped.booking.seriesId);
      expect(seriesItems).toHaveLength(2);
      expect(seriesItems.every((x) => x.title === 'Дейли (обновлено)')).toBe(true);

      // Сдвиг ежедневной серии вперёд на +1 день (`scope: 'all'`) проходит без самоконфликта 23P01.
      const shiftSeries = await cal.createBooking(cal.user, {
        selection: { mode: 'resource', resourceId: room.id },
        startsAt: '2033-02-01T07:00:00.000Z',
        endsAt: '2033-02-01T08:00:00.000Z',
        title: 'Сдвиг серии',
        recurrence: { frequency: 'daily', interval: 1, count: 3 },
      });
      const shifted = await cal.fx.api(
        cal.user,
        'PATCH',
        `/resources/bookings/${shiftSeries.booking.id}`,
        {
          body: {
            scope: 'all',
            startsAt: '2033-02-02T07:00:00.000Z',
            endsAt: '2033-02-02T08:00:00.000Z',
          },
        },
      );
      expect(shifted.status).toBe(200);

      // `cancel` с `scope: 'all'` отменяет все будущие вхождения серии.
      const cancelAll = await cal.fx.api(
        cal.user,
        'POST',
        `/resources/bookings/${skipped.booking.id}/cancel`,
        { body: { scope: 'all' } },
      );
      expect(cancelAll.status).toBe(200);

      const remaining = await cal.fx.prisma.resourceBooking.count({
        where: { seriesId: skipped.booking.seriesId!, status: { in: ['pending', 'confirmed'] } },
      });
      expect(remaining).toBe(0);
    });
  },
);
