import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_RESOURCE_TYPE_ACCESS,
  ErrorCode,
  RESOURCE_EVENTS,
  type AuthUser,
} from '@nodus/contracts';

import { ResourceBookingActionsService } from './resource-booking-actions.service.js';
import { ResourceBookingUpdateService } from './resource-booking-update.service.js';

/** Константы тестовых идентификаторов. */
const USER_ID = '00000000-0000-4000-8000-000000000001';
const TYPE_ID = '00000000-0000-4000-8000-000000000011';
const RES_1 = '00000000-0000-4000-8000-000000000101';
const RES_2 = '00000000-0000-4000-8000-000000000102';
const BOOKING_ID = '00000000-0000-4000-8000-000000000201';
const CHILD_ID = '00000000-0000-4000-8000-000000000202';

/** Фабрика авторизованного пользователя. */
const makeUser = (): AuthUser => ({
  id: USER_ID,
  email: 'u@nodus.test',
  displayName: 'Сотрудник',
  permissions: [],
});

/** Фабрика записи брони с присоединённым ресурсом, типом и опциональной дочерней бронью. */
function makeBooking(patch: Record<string, unknown> = {}) {
  return {
    id: BOOKING_ID,
    resourceId: RES_1,
    seriesId: null,
    linkedParentBookingId: null,
    holderUserId: USER_ID,
    createdById: USER_ID,
    title: 'Поездка',
    comment: null,
    startsAt: new Date(Date.now() - 120_000),
    endsAt: new Date(Date.now() + 3_600_000),
    slotIndex: 0,
    status: 'confirmed',
    hideDetails: false,
    customFields: {},
    resource: {
      id: RES_1,
      name: 'Авто',
      typeId: TYPE_ID,
      ownerUserId: null,
      type: { id: TYPE_ID, accessJson: DEFAULT_RESOURCE_TYPE_ACCESS, formJson: { fields: [] } },
    },
    linkedChildBookings: [],
    ...patch,
  };
}

describe('ResourceBookingUpdateService', () => {
  const bookingsRepo = {
    findById: vi.fn(),
    findSeriesTargets: vi.fn(),
    findOverlappingActive: vi.fn(),
    updateBooking: vi.fn(),
  };
  const resourcesRepo = { findById: vi.fn(), lockByIdsForUpdate: vi.fn() };
  const access = { resolveActor: vi.fn(), viewerFor: vi.fn(), canSeeDetails: vi.fn() };
  const presenter = { presentOne: vi.fn(), buildConflictReport: vi.fn() };
  const txObj = { resourceType: { findUnique: vi.fn() } };
  const txRunner = {
    runRetryable: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(txObj)),
  };
  const events = { emit: vi.fn() };
  const cfRegistry = { prepareUpdate: vi.fn() };
  let service: ResourceBookingUpdateService;

  beforeEach(() => {
    vi.clearAllMocks();
    access.resolveActor.mockResolvedValue({
      userId: USER_ID,
      departmentId: null,
      roleIds: [],
      canManageAll: false,
    });
    access.viewerFor.mockReturnValue({ canBook: true, canManageResources: false });
    access.canSeeDetails.mockReturnValue(true);
    resourcesRepo.findById.mockResolvedValue({ id: RES_1, typeId: TYPE_ID, status: 'available' });
    txObj.resourceType.findUnique.mockResolvedValue({
      id: TYPE_ID,
      allowOpenEnded: false,
      formJson: { fields: [] },
    });
    resourcesRepo.lockByIdsForUpdate.mockResolvedValue([
      { id: RES_1, quantity: 1 },
      { id: RES_2, quantity: 1 },
    ]);
    bookingsRepo.findOverlappingActive.mockResolvedValue([]);
    bookingsRepo.updateBooking.mockResolvedValue(makeBooking());
    cfRegistry.prepareUpdate.mockResolvedValue({ next: { k: 'v' } });
    presenter.presentOne.mockImplementation(async (row: { id: string }) => ({ id: row.id }));
    presenter.buildConflictReport.mockResolvedValue({
      conflicts: [{ bookingId: 'c1' }],
      suggestedSlots: [],
    });
    events.emit.mockResolvedValue(undefined);
    service = new ResourceBookingUpdateService(
      bookingsRepo as never,
      resourcesRepo as never,
      access as never,
      presenter as never,
      txRunner as never,
      events as never,
      cfRegistry as never,
    );
  });

  it('update проверяет 404, связанную бронь, статус, права, ресурс и бессрочность', async () => {
    bookingsRepo.findById.mockResolvedValueOnce(null);
    await expect(service.update(makeUser(), BOOKING_ID, { title: 'А' })).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });

    bookingsRepo.findById.mockResolvedValueOnce(makeBooking({ linkedParentBookingId: 'p1' }));
    await expect(service.update(makeUser(), BOOKING_ID, {})).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_LINKED_BOOKING_MANAGED_BY_PARENT,
    });

    bookingsRepo.findById.mockResolvedValueOnce(makeBooking({ status: 'cancelled' }));
    await expect(service.update(makeUser(), BOOKING_ID, {})).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_BOOKING_INVALID_STATE,
    });

    bookingsRepo.findById.mockResolvedValueOnce(makeBooking());
    access.canSeeDetails.mockReturnValueOnce(false);
    await expect(service.update(makeUser(), BOOKING_ID, {})).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });

    bookingsRepo.findById.mockResolvedValueOnce(makeBooking());
    resourcesRepo.findById.mockResolvedValueOnce({
      id: RES_1,
      typeId: TYPE_ID,
      status: 'maintenance',
    });
    await expect(service.update(makeUser(), BOOKING_ID, {})).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_UNAVAILABLE,
    });

    bookingsRepo.findById.mockResolvedValueOnce(makeBooking());
    await expect(service.update(makeUser(), BOOKING_ID, { endsAt: null })).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_OPEN_ENDED_NOT_ALLOWED,
    });
  });

  it('update обновляет серию (following/all), дочернюю бронь и customFields', async () => {
    const child = {
      id: CHILD_ID,
      resourceId: RES_2,
      status: 'confirmed',
      resource: { name: 'Водитель', ownerUserId: null },
    };
    const row = makeBooking({ seriesId: 's1', linkedChildBookings: [child] });
    bookingsRepo.findById.mockResolvedValue(row);
    bookingsRepo.findSeriesTargets.mockResolvedValue([row]);

    const res = await service.update(makeUser(), BOOKING_ID, {
      scope: 'following',
      startsAt: new Date(Date.now() + 60_000).toISOString(),
      endsAt: new Date(Date.now() + 3_600_000).toISOString(),
      title: '  Новое  ',
      comment: 'Ок',
      hideDetails: true,
      customFields: { k: 'v' },
    });
    expect(res).toEqual({ id: BOOKING_ID });
    expect(bookingsRepo.findSeriesTargets).toHaveBeenCalledTimes(1);
    expect(bookingsRepo.updateBooking).toHaveBeenCalledTimes(2);
    expect(cfRegistry.prepareUpdate).toHaveBeenCalledTimes(1);
    expect(events.emit).toHaveBeenCalledWith(
      txObj,
      RESOURCE_EVENTS.BOOKING_UPDATED,
      expect.any(Object),
      expect.any(Object),
    );
  });

  it('update обрабатывает конфликт слота, 23P01 и неверный интервал', async () => {
    const row = makeBooking({
      linkedChildBookings: [{ id: CHILD_ID, resourceId: RES_2, resource: { ownerUserId: null } }],
    });
    bookingsRepo.findById.mockResolvedValue(row);

    await expect(
      service.update(makeUser(), BOOKING_ID, {
        startsAt: '2026-12-10T10:00:00.000Z',
        endsAt: '2026-12-10T09:00:00.000Z',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });

    bookingsRepo.findOverlappingActive.mockResolvedValueOnce([{ resourceId: RES_1, slotIndex: 0 }]);
    await expect(service.update(makeUser(), BOOKING_ID, { title: 'Х' })).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_BOOKING_CONFLICT,
    });

    bookingsRepo.findOverlappingActive.mockResolvedValueOnce([{ resourceId: RES_2, slotIndex: 0 }]);
    await expect(service.update(makeUser(), BOOKING_ID, { title: 'Х' })).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_BOOKING_CONFLICT,
    });

    bookingsRepo.updateBooking.mockRejectedValueOnce({ code: '23P01' });
    await expect(service.update(makeUser(), BOOKING_ID, { title: 'Х' })).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_BOOKING_CONFLICT,
    });
  });
});

describe('ResourceBookingActionsService', () => {
  const bookingsRepo = { findById: vi.fn(), updateBooking: vi.fn(), findSeriesTargets: vi.fn() };
  const resourcesRepo = { cancelBookingsWithChildren: vi.fn() };
  const access = {
    resolveActor: vi.fn(),
    viewerFor: vi.fn(),
    canDecide: vi.fn(),
    canSeeDetails: vi.fn(),
  };
  const presenter = { presentOne: vi.fn() };
  const txObj = { tag: 'tx' };
  const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(txObj)) };
  const events = { emit: vi.fn() };
  let service: ResourceBookingActionsService;

  beforeEach(() => {
    vi.clearAllMocks();
    access.resolveActor.mockResolvedValue({
      userId: USER_ID,
      departmentId: null,
      roleIds: [],
      canManageAll: false,
    });
    access.viewerFor.mockReturnValue({ canBook: true, canManageResources: true });
    access.canDecide.mockReturnValue(true);
    access.canSeeDetails.mockReturnValue(true);
    presenter.presentOne.mockImplementation(async (row: { id: string }) => ({ id: row.id }));
    events.emit.mockResolvedValue(undefined);
    service = new ResourceBookingActionsService(
      bookingsRepo as never,
      resourcesRepo as never,
      access as never,
      presenter as never,
      txRunner as never,
      events as never,
    );
  });

  it('decide утверждает/отклоняет pending-бронь с дочерней или бросает 403/409', async () => {
    bookingsRepo.findById.mockResolvedValueOnce(makeBooking({ status: 'confirmed' }));
    await expect(
      service.decide(makeUser(), BOOKING_ID, { decision: 'approve' }),
    ).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_BOOKING_INVALID_STATE,
    });

    bookingsRepo.findById.mockResolvedValueOnce(makeBooking({ status: 'pending' }));
    access.canDecide.mockReturnValueOnce(false);
    await expect(
      service.decide(makeUser(), BOOKING_ID, { decision: 'reject' }),
    ).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });

    const child = {
      id: CHILD_ID,
      resourceId: RES_2,
      status: 'pending',
      resource: { ownerUserId: null },
    };
    bookingsRepo.findById.mockResolvedValueOnce(
      makeBooking({ status: 'pending', linkedChildBookings: [child] }),
    );
    bookingsRepo.updateBooking.mockResolvedValue(makeBooking({ status: 'confirmed' }));
    await service.decide(makeUser(), BOOKING_ID, { decision: 'approve', reason: 'Ок' });
    expect(bookingsRepo.updateBooking).toHaveBeenCalledTimes(2);
    expect(events.emit).toHaveBeenCalledWith(
      txObj,
      RESOURCE_EVENTS.BOOKING_STATUS_CHANGED,
      expect.objectContaining({ toStatus: 'confirmed' }),
      expect.any(Object),
    );
  });

  it('returnBooking возвращает активную бронь или бросает 403/409 для будущей', async () => {
    bookingsRepo.findById.mockResolvedValueOnce(makeBooking());
    access.canSeeDetails.mockReturnValueOnce(false);
    await expect(service.returnBooking(makeUser(), BOOKING_ID)).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });

    bookingsRepo.findById.mockResolvedValueOnce(
      makeBooking({ startsAt: new Date(Date.now() + 600_000) }),
    );
    await expect(service.returnBooking(makeUser(), BOOKING_ID)).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_BOOKING_INVALID_STATE,
    });

    const child = {
      id: CHILD_ID,
      resourceId: RES_2,
      status: 'confirmed',
      resource: { ownerUserId: null },
    };
    bookingsRepo.findById.mockResolvedValueOnce(makeBooking({ linkedChildBookings: [child] }));
    bookingsRepo.updateBooking.mockResolvedValue(makeBooking({ status: 'returned' }));
    await service.returnBooking(makeUser(), BOOKING_ID);
    expect(bookingsRepo.updateBooking).toHaveBeenCalledTimes(2);
    expect(events.emit).toHaveBeenCalledWith(
      txObj,
      RESOURCE_EVENTS.BOOKING_STATUS_CHANGED,
      expect.objectContaining({ status: 'returned' }),
      expect.any(Object),
    );
  });

  it('cancel отменяет одиночную бронь или серию (all) и проверяет 403/409', async () => {
    bookingsRepo.findById.mockResolvedValueOnce(makeBooking({ status: 'returned' }));
    await expect(service.cancel(makeUser(), BOOKING_ID, {})).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_BOOKING_INVALID_STATE,
    });

    bookingsRepo.findById.mockResolvedValueOnce(makeBooking());
    access.canSeeDetails.mockReturnValueOnce(false);
    await expect(service.cancel(makeUser(), BOOKING_ID, {})).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });

    const seriesRow = makeBooking({ seriesId: 's1' });
    bookingsRepo.findById.mockResolvedValue(seriesRow);
    bookingsRepo.findSeriesTargets.mockResolvedValueOnce([seriesRow, makeBooking({ id: 'b3' })]);
    await service.cancel(makeUser(), BOOKING_ID, { scope: 'all', reason: 'Отмена' });
    expect(resourcesRepo.cancelBookingsWithChildren).toHaveBeenCalledWith(
      [BOOKING_ID, 'b3'],
      txObj,
    );
    expect(events.emit).toHaveBeenCalledWith(
      txObj,
      RESOURCE_EVENTS.BOOKING_CANCELLED,
      expect.objectContaining({ occurrencesCount: 2 }),
      expect.any(Object),
    );
  });
});
