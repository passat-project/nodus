import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CUSTOM_FIELD_EVENTS, ErrorCode } from '@nodus/contracts';

import { EventDispatcher } from '../../src/core/events/event-dispatcher.js';
import {
  runTag,
  setupCalendarFixture,
  type CalendarTestFixture,
} from './calendar-resources.fixtures.js';
import { dispatchOwnEvent, eventIdOf } from './outbox-test-utils.js';

/**
 * Интеграция `custom-fields` (`target_kind = 'resource_type'`, #470, Р5):
 * - обязательные поля формы (`422 CUSTOM_FIELD_REQUIRED`);
 * - запрет привязки `counter` и формул на `resource_type` (`422 CUSTOM_FIELD_BINDING_INVALID`);
 * - удаление портального атрибута синхронно чистит `form_json` и асинхронно чистит `custom_fields` броней.
 */
describe.skipIf(!process.env.DATABASE_URL)(
  'calendar resources: кастомные атрибуты, запрет counter/формул и чистка при удалении (integration)',
  () => {
    let cal: CalendarTestFixture;

    beforeAll(async () => {
      cal = await setupCalendarFixture();
    }, 120_000);

    afterAll(async () => {
      await cal?.cleanup();
    });

    it('проверяет required-слот, запрещает counter и чистит форму/значения при удалении атрибута', async () => {
      // Создаём текстовый портальный атрибут.
      const defRes = await cal.fx.api(cal.admin, 'POST', '/custom-fields/definitions', {
        body: {
          type: 'text',
          name: runTag('Маршрут'),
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
      expect(defRes.status, await defRes.clone().text()).toBe(201);
      const def = (await defRes.json()) as { id: string };
      cal.trackDefinition(def.id);

      // Создаём тип ресурса с обязательным слотом в `form` и ресурс.
      const type = await cal.createType({
        name: runTag('Авто с формой'),
        form: {
          fields: [{ fieldId: def.id, state: 'required', width: 'full' }],
        },
      });
      const car = await cal.createResource(cal.admin, { typeId: type.id, name: 'Авто Форма' });

      // Попытка создать бронь без обязательного атрибута → 422 CUSTOM_FIELD_REQUIRED.
      const missingField = await cal.fx.api(cal.user, 'POST', '/resources/bookings', {
        body: {
          selection: { mode: 'resource', resourceId: car.id },
          startsAt: '2033-02-01T07:00:00.000Z',
          endsAt: '2033-02-01T08:00:00.000Z',
          title: 'Поездка без адреса',
          customFields: {},
        },
      });
      expect(missingField.status).toBe(422);
      expect((await cal.errorOf(missingField)).code).toBe(ErrorCode.CUSTOM_FIELD_REQUIRED);

      // С заполненным атрибутом → 201.
      const ok = await cal.createBooking(cal.user, {
        selection: { mode: 'resource', resourceId: car.id },
        startsAt: '2033-02-01T07:00:00.000Z',
        endsAt: '2033-02-01T08:00:00.000Z',
        title: 'Поездка в Минск',
        customFields: { [def.id]: 'ул. Немига, 5' },
      });
      expect(ok.booking.customFields[def.id]).toBe('ул. Немига, 5');

      // Запрет привязки `counter` к `resourceTypeIds` → 422 CUSTOM_FIELD_BINDING_INVALID.
      const counterRes = await cal.fx.api(cal.admin, 'POST', '/custom-fields/definitions', {
        body: {
          type: 'counter',
          name: runTag('Счётчик авто'),
          bindings: {
            processTypeIds: [],
            projectTypeIds: [],
            nodeKindIds: [],
            registryIds: [],
            resourceTypeIds: [type.id],
            employeeCard: false,
          },
        },
      });
      expect(counterRes.status).toBe(422);
      expect((await cal.errorOf(counterRes)).code).toBe(ErrorCode.CUSTOM_FIELD_BINDING_INVALID);

      // Удаляем атрибут: форма типа чистится синхронно, а `resource_bookings.custom_fields` — по outbox.
      const delRes = await cal.fx.api(cal.admin, 'DELETE', `/custom-fields/definitions/${def.id}`);
      expect(delRes.status).toBe(204);

      const typeAfter = await cal.fx.prisma.resourceType.findUniqueOrThrow({
        where: { id: type.id },
      });
      expect((typeAfter.formJson as { fields: unknown[] }).fields).toEqual([]);

      const evId = await eventIdOf(cal.fx.prisma, {
        type: CUSTOM_FIELD_EVENTS.DEFINITION_CHANGED,
        aggregateId: def.id,
      });
      await dispatchOwnEvent(cal.fx.app.get(EventDispatcher), cal.fx.prisma, evId);

      const bookingAfter = await cal.fx.prisma.resourceBooking.findUniqueOrThrow({
        where: { id: ok.booking.id },
      });
      expect(bookingAfter.customFields).toEqual({});
    });
  },
);
