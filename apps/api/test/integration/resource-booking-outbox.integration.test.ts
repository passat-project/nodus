import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RESOURCE_EVENTS } from '@nodus/contracts';

import { EventDispatcher } from '../../src/core/events/event-dispatcher.js';
import {
  runTag,
  setupCalendarFixture,
  type CalendarTestFixture,
} from './calendar-resources.fixtures.js';
import { dispatchOwnEvent, eventIdOf } from './outbox-test-utils.js';

/**
 * Outbox, 4 вида уведомлений (включая `hideDetails` и агрегат серии) и `Idempotency-Key` (#470, Р8).
 */
describe.skipIf(!process.env.DATABASE_URL)(
  'calendar resources: outbox, уведомления и Idempotency-Key (integration)',
  () => {
    let cal: CalendarTestFixture;

    beforeAll(async () => {
      cal = await setupCalendarFixture();
    }, 120_000);

    afterAll(async () => {
      await cal?.cleanup();
    });

    it('пишет outbox, доставляет 4 вида уведомлений без утечки hideDetails и реплеит Idempotency-Key', async () => {
      const type = await cal.createType({
        name: runTag('Согласование'),
        requiresApproval: true,
      });
      const room = await cal.createResource(cal.admin, {
        typeId: type.id,
        name: 'Зал Правления',
        ownerUserId: cal.driver.id,
      });

      // 1. `Idempotency-Key` на `POST /resources/bookings` возвращает тот же `booking.id` без дубля.
      const idemKey = `booking-${randomUUID()}`;
      const body = {
        selection: { mode: 'resource', resourceId: room.id },
        startsAt: '2033-03-10T07:00:00.000Z',
        endsAt: '2033-03-10T08:00:00.000Z',
        title: 'Секретный совет директоров',
        hideDetails: true,
      };
      const first = await cal.createBooking(cal.user, body, idemKey);
      const replay = await cal.createBooking(cal.user, body, idemKey);
      expect(replay.booking.id).toBe(first.booking.id);

      // Доставляем событие `resource.booking_created` → `driver` получает `resource.booking_approval_requested` без `title`!
      const dispatcher = cal.fx.app.get(EventDispatcher);
      const createdEvId = await eventIdOf(cal.fx.prisma, {
        type: RESOURCE_EVENTS.BOOKING_CREATED,
        aggregateId: first.booking.id,
      });
      await dispatchOwnEvent(dispatcher, cal.fx.prisma, createdEvId);

      const approvalNotif = await cal.fx.prisma.notification.findFirst({
        where: {
          userId: cal.driver.id,
          kind: 'resource.booking_approval_requested',
          sourceId: first.booking.id,
        },
      });
      expect(approvalNotif).toBeTruthy();
      expect(approvalNotif!.preview ?? '').not.toContain('Секретный совет');

      // 2. Согласование (`driver` подтверждает) → `user` получает `resource.booking_decision`.
      const decideRes = await cal.fx.api(
        cal.driver,
        'POST',
        `/resources/bookings/${first.booking.id}/decide`,
        { body: { decision: 'approve' } },
      );
      expect(decideRes.status).toBe(200);
      const decidedEvId = await eventIdOf(cal.fx.prisma, {
        type: RESOURCE_EVENTS.BOOKING_STATUS_CHANGED,
        aggregateId: first.booking.id,
      });
      await dispatchOwnEvent(dispatcher, cal.fx.prisma, decidedEvId);

      const decisionNotif = await cal.fx.prisma.notification.findFirst({
        where: {
          userId: cal.user.id,
          kind: 'resource.booking_decision',
          sourceId: first.booking.id,
        },
      });
      expect(decisionNotif).toBeTruthy();

      // 3. Отмена другим пользователем (`admin`) → `user` получает `resource.booking_cancelled_by_other`,
      //    а ответственный `driver` получает `resource.booking_assigned_owner`.
      const cancelRes = await cal.fx.api(
        cal.admin,
        'POST',
        `/resources/bookings/${first.booking.id}/cancel`,
        { body: { reason: 'Перенос' } },
      );
      expect(cancelRes.status).toBe(200);
      const cancelEvId = await eventIdOf(cal.fx.prisma, {
        type: RESOURCE_EVENTS.BOOKING_CANCELLED,
        aggregateId: first.booking.id,
      });
      await dispatchOwnEvent(dispatcher, cal.fx.prisma, cancelEvId);

      const cancelledNotif = await cal.fx.prisma.notification.findFirst({
        where: {
          userId: cal.user.id,
          kind: 'resource.booking_cancelled_by_other',
          sourceId: first.booking.id,
        },
      });
      expect(cancelledNotif).toBeTruthy();

      const ownerNotif = await cal.fx.prisma.notification.findFirst({
        where: {
          userId: cal.driver.id,
          kind: 'resource.booking_assigned_owner',
          sourceId: first.booking.id,
        },
      });
      expect(ownerNotif).toBeTruthy();
    });
  },
);
