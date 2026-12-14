import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@nodus/contracts';

import { ResourceBookingsController } from './resource-bookings.controller.js';
import { ResourceBookingsRepository } from './resource-bookings.repository.js';

/** Константы тестовых идентификаторов. */
const USER_ID = '00000000-0000-4000-8000-000000000001';
const OTHER_ID = '00000000-0000-4000-8000-000000000002';
const TYPE_ID = '00000000-0000-4000-8000-000000000011';
const RES_1 = '00000000-0000-4000-8000-000000000101';
const BOOKING_ID = '00000000-0000-4000-8000-000000000201';

/** Фабрика авторизованного пользователя. */
const makeUser = (): AuthUser => ({
  id: USER_ID,
  email: 'u@nodus.test',
  displayName: 'Сотрудник',
  permissions: [],
});

describe('ResourceBookingsController', () => {
  it('делегирует все 8 маршрутов в соответствующие сервисы', async () => {
    const bookings = { list: vi.fn(), create: vi.fn(), getById: vi.fn() };
    const updates = { update: vi.fn() };
    const actions = { decide: vi.fn(), returnBooking: vi.fn(), cancel: vi.fn() };
    const availability = { check: vi.fn() };
    const counters = { listApprovalRequests: vi.fn() };
    const ctrl = new ResourceBookingsController(
      bookings as never,
      updates as never,
      actions as never,
      availability as never,
      counters as never,
    );
    const user = makeUser();

    await ctrl.listApprovalRequests(user);
    await ctrl.checkAvailability({} as never, user);
    await ctrl.list({ from: 'a', to: 'b' }, user);
    await ctrl.create({} as never, user);
    await ctrl.getById(BOOKING_ID, user);
    await ctrl.update(BOOKING_ID, {}, user);
    await ctrl.decide(BOOKING_ID, { decision: 'approve' }, user);
    await ctrl.returnBooking(BOOKING_ID, user);
    await ctrl.cancel(BOOKING_ID, {}, user);

    expect(counters.listApprovalRequests).toHaveBeenCalledWith(user);
    expect(availability.check).toHaveBeenCalledTimes(1);
    expect(bookings.list).toHaveBeenCalledTimes(1);
    expect(bookings.create).toHaveBeenCalledTimes(1);
    expect(bookings.getById).toHaveBeenCalledWith(user, BOOKING_ID);
    expect(updates.update).toHaveBeenCalledWith(user, BOOKING_ID, {});
    expect(actions.decide).toHaveBeenCalledWith(user, BOOKING_ID, { decision: 'approve' });
    expect(actions.returnBooking).toHaveBeenCalledWith(user, BOOKING_ID);
    expect(actions.cancel).toHaveBeenCalledWith(user, BOOKING_ID, {});
  });
});

describe('ResourceBookingsRepository', () => {
  it('выполняет запросы выборки, создания, обновления и bulkRemoveCustomField', async () => {
    const prisma = {
      resourceBooking: {
        findMany: vi.fn().mockResolvedValue([]),
        findUnique: vi.fn().mockResolvedValue(null),
      },
      $executeRaw: vi.fn().mockResolvedValue(2),
    };
    const repo = new ResourceBookingsRepository(prisma as never);
    await repo.findInWindow({
      from: new Date(),
      to: new Date(),
      typeId: TYPE_ID,
      resourceId: RES_1,
      holderUserId: USER_ID,
      ownerUserId: OTHER_ID,
      includeCancelled: true,
    });
    await repo.findById(BOOKING_ID);
    expect(
      await repo.findOverlappingActive({ resourceIds: [], startsAt: new Date(), endsAt: null }),
    ).toEqual([]);
    await repo.findOverlappingActive({
      resourceIds: [RES_1],
      startsAt: new Date(),
      endsAt: new Date(),
      excludeBookingIds: [BOOKING_ID],
    });
    expect(await repo.findBusyInRange([], new Date(), new Date())).toEqual([]);
    await repo.findBusyInRange([RES_1], new Date(), new Date(), [BOOKING_ID]);
    expect(await repo.bulkRemoveCustomField('cf-1')).toBe(2);

    const tx = {
      resourceBookingSeries: { create: vi.fn().mockResolvedValue({ id: 's1' }) },
      resourceBooking: {
        create: vi.fn().mockResolvedValue({ id: BOOKING_ID }),
        update: vi.fn().mockResolvedValue({ id: BOOKING_ID }),
        findMany: vi.fn().mockResolvedValue([]),
      },
    };
    await repo.createSeries({} as never, tx as never);
    await repo.createBooking({} as never, tx as never);
    await repo.updateBooking(BOOKING_ID, {}, tx as never);
    await repo.findSeriesTargets(
      's1',
      BOOKING_ID,
      new Date('2099-01-01T00:00:00.000Z'),
      new Date('2026-01-01T00:00:00.000Z'),
      tx as never,
    );
    expect(tx.resourceBooking.findMany).toHaveBeenCalledTimes(1);
  });
});
