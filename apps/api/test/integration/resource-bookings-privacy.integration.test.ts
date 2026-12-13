import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ErrorCode, resourceBookingSchema } from '@nodus/contracts';

import {
  runTag,
  setupCalendarFixture,
  type CalendarTestFixture,
} from './calendar-resources.fixtures.js';

/**
 * Приватность `hideDetails: true` в API-ответах и `409 conflicts` (#470, Р7/Р8).
 */
describe.skipIf(!process.env.DATABASE_URL)(
  'calendar resources: приватность hideDetails (integration)',
  () => {
    let cal: CalendarTestFixture;

    beforeAll(async () => {
      cal = await setupCalendarFixture();
    }, 120_000);

    afterAll(async () => {
      await cal?.cleanup();
    });

    it('маскирует title/comment/customFields для постороннего в GET и в 409 conflicts', async () => {
      const type = await cal.createType({ name: runTag('Переговорные') });
      const room = await cal.createResource(cal.admin, {
        typeId: type.id,
        name: 'Кабинет 401',
        ownerUserId: cal.aho.id,
      });

      const created = await cal.createBooking(cal.user, {
        selection: { mode: 'resource', resourceId: room.id },
        startsAt: '2032-09-01T07:00:00.000Z',
        endsAt: '2032-09-01T08:00:00.000Z',
        title: 'Секретные переговоры M&A',
        comment: 'Только для руководства',
        hideDetails: true,
      });

      // Организатор, ответственный и админ видят детали.
      for (const privileged of [cal.user, cal.aho, cal.admin]) {
        const res = await cal.fx.api(
          privileged,
          'GET',
          `/resources/bookings/${created.booking.id}`,
        );
        expect(res.status).toBe(200);
        const dto = resourceBookingSchema.parse(await res.json());
        expect(dto.detailsHidden).toBe(false);
        expect(dto.title).toBe('Секретные переговоры M&A');
        expect(dto.comment).toBe('Только для руководства');
      }

      // Посторонний сотрудник (`driver`) видит `detailsHidden: true` и `null` вместо текста.
      const strangerOne = await cal.fx.api(
        cal.driver,
        'GET',
        `/resources/bookings/${created.booking.id}`,
      );
      expect(strangerOne.status).toBe(200);
      const masked = resourceBookingSchema.parse(await strangerOne.json());
      expect(masked.detailsHidden).toBe(true);
      expect(masked.title).toBeNull();
      expect(masked.comment).toBeNull();
      expect(masked.customFields).toEqual({});

      // В `409 conflicts` при попытке занять то же время посторонний тоже не получает `title`!
      const conflictRes = await cal.fx.api(cal.driver, 'POST', '/resources/bookings', {
        body: {
          selection: { mode: 'resource', resourceId: room.id },
          startsAt: '2032-09-01T07:30:00.000Z',
          endsAt: '2032-09-01T08:30:00.000Z',
          title: 'Моя встреча',
        },
      });
      expect(conflictRes.status).toBe(409);
      const err = await cal.errorOf(conflictRes);
      expect(err.code).toBe(ErrorCode.RESOURCE_BOOKING_CONFLICT);
      const conflicts = (
        err.details as { conflicts: Array<{ title: string | null; detailsHidden: boolean }> }
      ).conflicts;
      expect(conflicts).toHaveLength(1);
      expect(conflicts[0]).toMatchObject({ title: null, detailsHidden: true });
    });
  },
);
