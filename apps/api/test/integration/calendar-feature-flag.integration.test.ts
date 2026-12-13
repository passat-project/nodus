import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { FeatureFlagService } from '../../src/core/feature-flags/feature-flag.service.js';
import {
  RESOURCE_TYPE_READER,
  type ResourceTypeReader,
} from '../../src/modules/calendar/ports/resource-type-reader.port.js';
import {
  runTag,
  setupCalendarFixture,
  type CalendarTestFixture,
} from './calendar-resources.fixtures.js';

/**
 * Выключенный фичефлаг `calendar` (I10, #470, Р1/Р5):
 * - все маршруты `/resources*` отдают 404;
 * - read-порт `RESOURCE_TYPE_READER` возвращает пустой список / 0 usage;
 * - уборка слота формы при удалении атрибута продолжает работать безусловно.
 */
describe.skipIf(!process.env.DATABASE_URL)(
  'calendar resources: фичефлаг calendar = false (I10, integration)',
  () => {
    let cal: CalendarTestFixture;

    beforeAll(async () => {
      cal = await setupCalendarFixture();
    }, 120_000);

    afterAll(async () => {
      await cal?.cleanup();
    });

    it('при calendar=false маршруты дают 404, read-порт fail-closed, а чистка форм при удалении атрибута работает', async () => {
      const defRes = await cal.fx.api(cal.admin, 'POST', '/custom-fields/definitions', {
        body: {
          type: 'text',
          name: runTag('Поле под флагом'),
          bindings: {
            processTypeIds: [],
            projectTypeIds: [],
            nodeKindIds: [],
            registryIds: [],
            resourceTypeIds: [],
            employeeCard: false,
          },
        },
      });
      expect(defRes.status).toBe(201);
      const def = (await defRes.json()) as { id: string };
      cal.trackDefinition(def.id);

      const type = await cal.createType({
        name: runTag('Тип флага'),
        form: { fields: [{ fieldId: def.id, state: 'optional', width: 'full' }] },
      });

      const flags = cal.fx.app.get(FeatureFlagService);
      await flags.setEnabled('calendar', false);

      try {
        expect((await cal.fx.api(cal.user, 'GET', '/resources/types')).status).toBe(404);
        expect((await cal.fx.api(cal.user, 'GET', '/resources')).status).toBe(404);
        expect(
          (
            await cal.fx.api(
              cal.user,
              'GET',
              '/resources/bookings?from=2033-01-01T00:00:00.000Z&to=2033-01-02T00:00:00.000Z',
            )
          ).status,
        ).toBe(404);

        const reader = cal.fx.app.get<ResourceTypeReader>(RESOURCE_TYPE_READER);
        expect(await reader.listRefs()).toEqual([]);
        expect(await reader.countBookingsWithField(def.id)).toBe(0);

        // Удаление атрибута при выключенном `calendar` всё равно чистит `form_json` типа ресурса!
        const delRes = await cal.fx.api(
          cal.admin,
          'DELETE',
          `/custom-fields/definitions/${def.id}`,
        );
        expect(delRes.status).toBe(204);
        const typeAfter = await cal.fx.prisma.resourceType.findUniqueOrThrow({
          where: { id: type.id },
        });
        expect((typeAfter.formJson as { fields: unknown[] }).fields).toEqual([]);
      } finally {
        await flags.setEnabled('calendar', true);
      }
    });
  },
);
