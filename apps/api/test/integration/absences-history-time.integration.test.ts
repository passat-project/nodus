import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ErrorCode, absenceHistoryEntrySchema } from '@nodus/contracts';

import { companyDate } from '../../src/core/time/company-time.js';
import { setupAbsencesFixture, type AbsencesTestFixture } from './absences-fixtures.js';

/**
 * Интеграционная проверка частичного дня (`startTime`/`endTime`) и журнала
 * истории (`GET /absences/history`, #1171): сервер валидирует время на
 * создании/растяжении (400/422 вместо 500 от Postgres CHECK) и ограничивает
 * историю по правам и валидному окну дат.
 */
describe.skipIf(!process.env.DATABASE_URL)(
  'absences: частичный день и история (integration)',
  () => {
    let absences: AbsencesTestFixture;
    let fx: AbsencesTestFixture['fx'];
    let employee: AbsencesTestFixture['employee'];
    let stranger: AbsencesTestFixture['stranger'];
    let add: AbsencesTestFixture['add'];
    let errorOf: AbsencesTestFixture['errorOf'];

    beforeAll(async () => {
      absences = await setupAbsencesFixture();
      ({ fx, employee, stranger, add, errorOf } = absences);
    }, 120_000);

    afterAll(async () => {
      await absences?.cleanup();
    });

    it('частичный день (startTime/endTime) и журнал истории (GET /absences/history)', async () => {
      // Многодневное с временем — 400 VALIDATION_FAILED (не 500 от Postgres CHECK).
      const badCreate = await fx.api(employee, 'POST', '/absences', {
        body: {
          userId: employee.id,
          type: 'day_off',
          startDate: '2034-04-10',
          endDate: '2034-04-11',
          startTime: '15:00',
          endTime: '17:00',
        },
      });
      expect(badCreate.status).toBe(400);

      // Однодневное со временем создаётся и валидируется при растяжении на 2+ дня.
      const partial = await add(employee, {
        userId: employee.id,
        type: 'day_off',
        startDate: '2034-04-10',
        endDate: '2034-04-10',
        startTime: '15:00',
        endTime: '17:00',
      });
      expect(partial).toMatchObject({ startTime: '15:00', endTime: '17:00' });

      const stretchWithoutClear = await fx.api(employee, 'PATCH', `/absences/${partial.id}`, {
        body: { endDate: '2034-04-12' },
      });
      expect(stretchWithoutClear.status).toBe(422);
      expect(await errorOf(stretchWithoutClear)).toMatchObject({
        code: ErrorCode.ABSENCE_PERIOD_INVALID,
        details: { reason: 'time_multi_day' },
      });

      const stretchWithClear = await fx.api(employee, 'PATCH', `/absences/${partial.id}`, {
        body: { endDate: '2034-04-12', startTime: null, endTime: null },
      });
      expect(stretchWithClear.status).toBe(200);

      // Журнал истории: валидация границ, RBAC и видимость только своих записей.
      const today = companyDate(new Date());
      const badRange = await fx.api(
        employee,
        'GET',
        `/absences/history?from=${today}&to=2020-01-01`,
      );
      expect(badRange.status).toBe(400);

      const foreignHistory = await fx.api(
        employee,
        'GET',
        `/absences/history?from=${today}&to=${today}&userId=${stranger.id}`,
      );
      expect(foreignHistory.status).toBe(403);

      const ownHistory = await fx.api(
        employee,
        'GET',
        `/absences/history?from=${today}&to=${today}`,
      );
      expect(ownHistory.status).toBe(200);
      const entries = ((await ownHistory.json()) as unknown[]).map((row) =>
        absenceHistoryEntrySchema.parse(row),
      );
      expect(entries.some((row) => row.absenceId === partial.id && row.action === 'create')).toBe(
        true,
      );
    });
  },
);
