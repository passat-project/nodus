import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ErrorCode, resourceBookingSchema } from '@nodus/contracts';

import {
  runTag,
  setupCalendarFixture,
  type CalendarTestFixture,
} from './calendar-resources.fixtures.js';

/**
 * Матрица прав доступа и бизнес-ограничений (#470, Р2/Р7):
 * - ≥ 3 учётки (`user`, `aho`, `driver`, `admin`);
 * - `GET /types` для всех, `POST/PATCH/archive/restore /types` только `WORKFLOW_MANAGE`;
 * - per-type `manageResources` и `book`, чужой `holderUserId`, `decide`, `return`;
 * - `RESOURCE_TYPE_IN_USE` (409) и `RESOURCE_HAS_ACTIVE_BOOKINGS` (409 + `cancelFutureBookings`).
 */
describe.skipIf(!process.env.DATABASE_URL)(
  'calendar resources: права доступа, согласование, возврат и ограничения типов (integration)',
  () => {
    let cal: CalendarTestFixture;

    beforeAll(async () => {
      cal = await setupCalendarFixture();
    }, 120_000);

    afterAll(async () => {
      await cal?.cleanup();
    });

    it('разделяет права user / АХО / driver / admin на типы, ресурсы, чужой holderUserId и decide', async () => {
      // `GET /resources/types` доступен обычному сотруднику без `WORKFLOW_MANAGE`.
      const listTypes = await cal.fx.api(cal.user, 'GET', '/resources/types');
      expect(listTypes.status).toBe(200);

      // `POST /resources/types` запрещён без `WORKFLOW_MANAGE`.
      const forbidType = await cal.fx.api(cal.user, 'POST', '/resources/types', {
        body: { name: runTag('Запрещённый') },
      });
      expect(forbidType.status).toBe(403);

      // `admin` создаёт тип с согласованием и правом наполнения для `aho`.
      const type = await cal.createType({
        name: runTag('Спецтехника'),
        requiresApproval: true,
        allowQuantityPool: true,
        allowOpenEnded: true,
        access: {
          book: { mode: 'all', roleIds: [], departmentIds: [], userIds: [] },
          manageResources: {
            mode: 'restricted',
            roleIds: [],
            departmentIds: [],
            userIds: [cal.aho.id],
          },
        },
      });

      // `user` не может добавлять ресурсы этого типа → 403; `aho` может → 201.
      const forbidRes = await cal.fx.api(cal.user, 'POST', '/resources', {
        body: { typeId: type.id, name: 'Нивелир' },
      });
      expect(forbidRes.status).toBe(403);

      const res = await cal.createResource(cal.aho, {
        typeId: type.id,
        name: 'Тахеометр',
        quantity: 2,
        ownerUserId: cal.driver.id,
      });

      // `user` не может оформить бронь на чужого `holderUserId` → 403.
      const foreignHolder = await cal.fx.api(cal.user, 'POST', '/resources/bookings', {
        body: {
          selection: { mode: 'resource', resourceId: res.id },
          startsAt: '2032-10-01T07:00:00.000Z',
          endsAt: null,
          holderUserId: cal.aho.id,
          title: 'За коллегу',
        },
      });
      expect(foreignHolder.status).toBe(403);

      // `user` создаёт бронь с `requiresApproval: true` → статус `pending`.
      const pending = await cal.createBooking(cal.user, {
        selection: { mode: 'resource', resourceId: res.id },
        startsAt: new Date(Date.now() - 300_000).toISOString(),
        endsAt: null,
        title: 'Геодезия на объекте',
      });
      expect(pending.booking.status).toBe('pending');

      // Сам `user` не может утвердить свою заявку → 403; `driver` (ownerUserId) утверждает → 200 confirmed.
      const selfDecide = await cal.fx.api(
        cal.user,
        'POST',
        `/resources/bookings/${pending.booking.id}/decide`,
        { body: { decision: 'approve' } },
      );
      expect(selfDecide.status).toBe(403);

      const okDecide = await cal.fx.api(
        cal.driver,
        'POST',
        `/resources/bookings/${pending.booking.id}/decide`,
        { body: { decision: 'approve' } },
      );
      expect(okDecide.status).toBe(200);
      expect(resourceBookingSchema.parse(await okDecide.json()).status).toBe('confirmed');

      // `RESOURCE_TYPE_IN_USE`: нельзя отключить пул, бессрочность или архивировать тип с живым ресурсом.
      const disablePool = await cal.fx.api(cal.admin, 'PATCH', `/resources/types/${type.id}`, {
        body: { allowQuantityPool: false },
      });
      expect(disablePool.status).toBe(409);
      expect((await cal.errorOf(disablePool)).code).toBe(ErrorCode.RESOURCE_TYPE_IN_USE);

      const disableOpen = await cal.fx.api(cal.admin, 'PATCH', `/resources/types/${type.id}`, {
        body: { allowOpenEnded: false },
      });
      expect(disableOpen.status).toBe(409);
      expect((await cal.errorOf(disableOpen)).code).toBe(ErrorCode.RESOURCE_TYPE_IN_USE);

      const archiveTypeBusy = await cal.fx.api(
        cal.admin,
        'POST',
        `/resources/types/${type.id}/archive`,
        { body: {} },
      );
      expect(archiveTypeBusy.status).toBe(409);
      expect((await cal.errorOf(archiveTypeBusy)).code).toBe(ErrorCode.RESOURCE_TYPE_IN_USE);

      // Досрочный возврат начавшейся брони → `returned` + непустой `endsAt`.
      const retRes = await cal.fx.api(
        cal.user,
        'POST',
        `/resources/bookings/${pending.booking.id}/return`,
        { body: {} },
      );
      expect(retRes.status).toBe(200);
      const returned = resourceBookingSchema.parse(await retRes.json());
      expect(returned.status).toBe('returned');
      expect(returned.endsAt).toBeTruthy();

      // Возврат будущей брони запрещён → 409 RESOURCE_BOOKING_INVALID_STATE.
      const future = await cal.createBooking(cal.aho, {
        selection: { mode: 'resource', resourceId: res.id },
        startsAt: '2032-11-01T07:00:00.000Z',
        endsAt: '2032-11-01T09:00:00.000Z',
        title: 'Будущая бронь (автоподтверждена для АХО)',
      });
      expect(future.booking.status).toBe('confirmed');

      const earlyReturn = await cal.fx.api(
        cal.aho,
        'POST',
        `/resources/bookings/${future.booking.id}/return`,
        { body: {} },
      );
      expect(earlyReturn.status).toBe(409);
      expect((await cal.errorOf(earlyReturn)).code).toBe(ErrorCode.RESOURCE_BOOKING_INVALID_STATE);

      // Архивация ресурса без `cancelFutureBookings` → 409, с `cancelFutureBookings: true` → 200.
      const archiveResFail = await cal.fx.api(cal.aho, 'POST', `/resources/${res.id}/archive`, {
        body: {},
      });
      expect(archiveResFail.status).toBe(409);
      expect((await cal.errorOf(archiveResFail)).code).toBe(ErrorCode.RESOURCE_HAS_ACTIVE_BOOKINGS);

      const archiveResOk = await cal.fx.api(cal.aho, 'POST', `/resources/${res.id}/archive`, {
        body: { cancelFutureBookings: true },
      });
      expect(archiveResOk.status).toBe(200);
    });
  },
);
