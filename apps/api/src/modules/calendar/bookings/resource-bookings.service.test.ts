import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_RESOURCE_TYPE_ACCESS,
  ErrorCode,
  RESOURCE_EVENTS,
  type AuthUser,
} from '@nodus/contracts';

import { ResourceBookingsController } from './resource-bookings.controller.js';
import { ResourceBookingsRepository } from './resource-bookings.repository.js';
import { ResourceBookingsService } from './resource-bookings.service.js';

/** Константные идентификаторы для тестов. */
const USER_ID = '00000000-0000-4000-8000-000000000001';
const OTHER_ID = '00000000-0000-4000-8000-000000000002';
const TYPE_ID = '00000000-0000-4000-8000-000000000011';
const RES_1 = '00000000-0000-4000-8000-000000000101';
const RES_2 = '00000000-0000-4000-8000-000000000102';
const BOOKING_ID = '00000000-0000-4000-8000-000000000201';

/** Фабрика авторизованного пользователя. */
const makeUser = (): AuthUser => ({
  id: USER_ID,
  email: 'u@nodus.test',
  displayName: 'Сотрудник',
  permissions: [],
});

/** Фабрика записи брони с вложенными связями. */
function makeBookingRow(patch: Record<string, unknown> = {}) {
  return {
    id: BOOKING_ID,
    resourceId: RES_1,
    seriesId: null,
    holderUserId: USER_ID,
    createdById: USER_ID,
    title: 'Поездка',
    startsAt: new Date('2026-12-10T08:00:00.000Z'),
    endsAt: new Date('2026-12-10T09:00:00.000Z'),
    status: 'confirmed',
    hideDetails: false,
    resource: { name: 'Авто', typeId: TYPE_ID, ownerUserId: null },
    linkedChildBookings: [],
    ...patch,
  };
}

describe('ResourceBookingsService', () => {
  const bookingsRepo = {
    findInWindow: vi.fn(),
    findById: vi.fn(),
    findOverlappingActive: vi.fn(),
    createSeries: vi.fn(),
    createBooking: vi.fn(),
  };
  const resourcesRepo = { lockByIdsForUpdate: vi.fn() };
  const availability = { resolveCandidates: vi.fn() };
  const access = {
    resolveActor: vi.fn(),
    viewerFor: vi.fn(),
    canDecide: vi.fn(),
    resolveApprovalManagerUserIds: vi.fn(),
  };
  const presenter = { presentMany: vi.fn(), presentOne: vi.fn(), buildConflictReport: vi.fn() };
  const txObj = { tag: 'tx' };
  const txRunner = {
    runRetryable: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(txObj)),
  };
  const events = { emit: vi.fn() };
  const cfRegistry = { prepareCreate: vi.fn() };
  let service: ResourceBookingsService;

  beforeEach(() => {
    vi.clearAllMocks();
    access.resolveActor.mockResolvedValue({
      userId: USER_ID,
      departmentId: null,
      roleIds: [],
      canManageAll: false,
    });
    access.viewerFor.mockReturnValue({ canBook: true, canManageResources: false });
    access.canDecide.mockReturnValue(false);
    access.resolveApprovalManagerUserIds.mockResolvedValue(['mgr-1']);
    availability.resolveCandidates.mockResolvedValue({
      type: {
        id: TYPE_ID,
        allowOpenEnded: false,
        requiresApproval: false,
        linkedResourceTypeId: null,
        formJson: { fields: [] },
        accessJson: DEFAULT_RESOURCE_TYPE_ACCESS,
      },
      primaryIds: [RES_1],
      linkedIds: [],
    });
    resourcesRepo.lockByIdsForUpdate.mockResolvedValue([
      {
        id: RES_1,
        type_id: TYPE_ID,
        name: 'Авто',
        quantity: 1,
        status: 'available',
        owner_user_id: null,
      },
    ]);
    bookingsRepo.findOverlappingActive.mockResolvedValue([]);
    cfRegistry.prepareCreate.mockResolvedValue({});
    presenter.presentOne.mockImplementation(async (row: { id: string }) => ({ id: row.id }));
    presenter.buildConflictReport.mockResolvedValue({
      conflicts: [{ bookingId: 'x' }],
      suggestedSlots: [],
    });
    events.emit.mockResolvedValue(undefined);
    service = new ResourceBookingsService(
      bookingsRepo as never,
      resourcesRepo as never,
      availability as never,
      access as never,
      presenter as never,
      txRunner as never,
      events as never,
      cfRegistry as never,
    );
  });

  it('list валидирует диапазон дат и возвращает презентованные брони', async () => {
    await expect(
      service.list(makeUser(), {
        from: '2026-12-10T10:00:00.000Z',
        to: '2026-12-10T10:00:00.000Z',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    await expect(
      service.list(makeUser(), {
        from: '2025-01-01T00:00:00.000Z',
        to: '2026-12-31T00:00:00.000Z',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });

    bookingsRepo.findInWindow.mockResolvedValueOnce([makeBookingRow()]);
    presenter.presentMany.mockResolvedValueOnce([{ id: BOOKING_ID }]);
    const res = await service.list(makeUser(), {
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-15T00:00:00.000Z',
    });
    expect(res.items).toEqual([{ id: BOOKING_ID }]);
  });

  it('getById бросает 404 или возвращает карточку', async () => {
    bookingsRepo.findById.mockResolvedValueOnce(null);
    await expect(service.getById(makeUser(), BOOKING_ID)).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });

    bookingsRepo.findById.mockResolvedValueOnce(makeBookingRow());
    expect(await service.getById(makeUser(), BOOKING_ID)).toEqual({ id: BOOKING_ID });
  });

  it('create проверяет права, бессрочность, чужого держателя и пустой пул', async () => {
    const base = {
      selection: { mode: 'resource' as const, resourceId: RES_1 },
      title: 'Бронь',
      startsAt: '2026-12-10T08:00:00.000Z',
      endsAt: '2026-12-10T09:00:00.000Z',
    };

    access.viewerFor.mockReturnValueOnce({ canBook: false, canManageResources: false });
    await expect(service.create(makeUser(), base)).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });

    await expect(service.create(makeUser(), { ...base, endsAt: null })).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_OPEN_ENDED_NOT_ALLOWED,
    });

    await expect(
      service.create(makeUser(), { ...base, holderUserId: OTHER_ID }),
    ).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });

    availability.resolveCandidates.mockResolvedValueOnce({
      type: { id: TYPE_ID, allowOpenEnded: true, accessJson: DEFAULT_RESOURCE_TYPE_ACCESS },
      primaryIds: [],
      linkedIds: [],
    });
    await expect(service.create(makeUser(), base)).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_UNAVAILABLE,
    });
  });

  it('create создаёт pending-бронь с approvalManagerUserIds и парную/серийную бронь с skip', async () => {
    availability.resolveCandidates.mockResolvedValueOnce({
      type: {
        id: TYPE_ID,
        allowOpenEnded: false,
        requiresApproval: true,
        linkedResourceTypeId: 't2',
        formJson: { fields: [] },
        accessJson: DEFAULT_RESOURCE_TYPE_ACCESS,
      },
      primaryIds: [RES_1],
      linkedIds: [RES_2],
    });
    resourcesRepo.lockByIdsForUpdate.mockResolvedValueOnce([
      {
        id: RES_1,
        type_id: TYPE_ID,
        name: 'Авто',
        quantity: 1,
        status: 'available',
        owner_user_id: null,
      },
      {
        id: RES_2,
        type_id: 't2',
        name: 'Водитель',
        quantity: 1,
        status: 'available',
        owner_user_id: null,
      },
    ]);
    const row = makeBookingRow({ status: 'pending' });
    bookingsRepo.createBooking.mockResolvedValue(row);
    bookingsRepo.findById.mockResolvedValueOnce(row);

    const res = await service.create(makeUser(), {
      selection: { mode: 'resource', resourceId: RES_1 },
      title: 'Выезд',
      startsAt: '2026-12-10T08:00:00.000Z',
      endsAt: '2026-12-10T09:00:00.000Z',
      withLinked: true,
    });
    expect(res.createdCount).toBe(1);
    expect(events.emit).toHaveBeenCalledWith(
      txObj,
      RESOURCE_EVENTS.BOOKING_CREATED,
      expect.objectContaining({ approvalManagerUserIds: ['mgr-1'] }),
      expect.any(Object),
    );

    // Серия из 2 вхождений с conflictPolicy='skip': первое занято, второе свободно.
    bookingsRepo.findOverlappingActive
      .mockResolvedValueOnce([{ resourceId: RES_1, slotIndex: 0 }])
      .mockResolvedValueOnce([]);
    bookingsRepo.createBooking.mockResolvedValue(makeBookingRow({ seriesId: 's1' }));
    bookingsRepo.findById.mockResolvedValueOnce(makeBookingRow({ seriesId: 's1' }));
    const skipped = await service.create(makeUser(), {
      selection: { mode: 'resource', resourceId: RES_1 },
      title: 'Повтор',
      startsAt: '2026-12-10T08:00:00.000Z',
      endsAt: '2026-12-10T09:00:00.000Z',
      recurrence: { frequency: 'daily', interval: 1, count: 2 },
      conflictPolicy: 'skip',
    });
    expect(skipped.createdCount).toBe(1);
    expect(skipped.skippedDates).toHaveLength(1);
  });

  it('create перехватывает конфликт слота, все пропущенные даты и SQLSTATE 23P01', async () => {
    const body = {
      selection: { mode: 'resource' as const, resourceId: RES_1 },
      title: 'Б',
      startsAt: '2026-12-10T08:00:00.000Z',
      endsAt: '2026-12-10T09:00:00.000Z',
    };

    bookingsRepo.findOverlappingActive.mockResolvedValueOnce([{ resourceId: RES_1, slotIndex: 0 }]);
    await expect(service.create(makeUser(), body)).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_BOOKING_CONFLICT,
    });

    bookingsRepo.findOverlappingActive.mockResolvedValueOnce([{ resourceId: RES_1, slotIndex: 0 }]);
    await expect(
      service.create(makeUser(), { ...body, conflictPolicy: 'skip' }),
    ).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_BOOKING_CONFLICT,
    });

    bookingsRepo.createBooking.mockRejectedValueOnce({ code: '23P01' });
    await expect(service.create(makeUser(), body)).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_BOOKING_CONFLICT,
    });

    bookingsRepo.createBooking.mockRejectedValueOnce(new Error('unexpected'));
    await expect(service.create(makeUser(), body)).rejects.toThrow('unexpected');
  });
});

describe('ResourceBookingsController', () => {
  it('делегирует все 8 маршрутов в соответствующие сервисы', async () => {
    const bookings = { list: vi.fn(), create: vi.fn(), getById: vi.fn() };
    const updates = { update: vi.fn() };
    const actions = { decide: vi.fn(), returnBooking: vi.fn(), cancel: vi.fn() };
    const availability = { check: vi.fn() };
    const ctrl = new ResourceBookingsController(
      bookings as never,
      updates as never,
      actions as never,
      availability as never,
    );
    const user = makeUser();

    await ctrl.checkAvailability({} as never, user);
    await ctrl.list({ from: 'a', to: 'b' }, user);
    await ctrl.create({} as never, user);
    await ctrl.getById(BOOKING_ID, user);
    await ctrl.update(BOOKING_ID, {}, user);
    await ctrl.decide(BOOKING_ID, { decision: 'approve' }, user);
    await ctrl.returnBooking(BOOKING_ID, user);
    await ctrl.cancel(BOOKING_ID, {}, user);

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
    await repo.findBusyInRange([RES_1], new Date(), new Date(), BOOKING_ID);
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
      new Date('2099-01-01T00:00:00.000Z'),
      new Date('2026-01-01T00:00:00.000Z'),
      tx as never,
    );
    expect(tx.resourceBooking.findMany).toHaveBeenCalledTimes(1);
  });
});
