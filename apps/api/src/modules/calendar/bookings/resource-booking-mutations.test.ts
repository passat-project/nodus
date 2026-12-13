import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_RESOURCE_TYPE_ACCESS,
  ErrorCode,
  RESOURCE_EVENTS,
  type AuthUser,
} from '@nodus/contracts';

import { ResourceBookingUpdateService } from './resource-booking-update.service.js';

/** Константы тестовых идентификаторов. */
const USER_ID = '00000000-0000-4000-8000-000000000001';
const TYPE_ID = '00000000-0000-4000-8000-000000000011';
const OTHER_TYPE_ID = '00000000-0000-4000-8000-000000000012';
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
      type: {
        id: TYPE_ID,
        accessJson: DEFAULT_RESOURCE_TYPE_ACCESS,
        formJson: { fields: [] },
        requiresApproval: false,
        allowOpenEnded: false,
        linkedResourceTypeId: null,
        linkedResourceOptional: true,
        archivedAt: null,
      },
    },
    linkedChildBookings: [],
    ...patch,
  };
}

describe('ResourceBookingUpdateService', () => {
  const bookingsRepo = {
    findById: vi.fn(),
    findSeriesTargets: vi.fn(),
    findBusyInRange: vi.fn(),
    lockBookingsForUpdate: vi.fn(),
    shiftSlotsTemporarily: vi.fn(),
    batchUpdateBookings: vi.fn(),
    cancelManyByIds: vi.fn(),
    createManyBookings: vi.fn(),
  };
  const resourcesRepo = { findById: vi.fn(), findAll: vi.fn(), lockByIdsForUpdate: vi.fn() };
  const typesRepo = { findById: vi.fn() };
  const access = {
    resolveActor: vi.fn(),
    viewerFor: vi.fn(),
    canManageBooking: vi.fn(),
    canDecide: vi.fn(),
    filterActiveUserIds: vi.fn(),
    resolveApprovalManagerUserIds: vi.fn(),
  };
  const presenter = { presentOne: vi.fn(), buildConflictReport: vi.fn() };
  const txObj = {};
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
      departmentIds: [],
      roleIds: [],
      canManageAll: false,
    });
    access.viewerFor.mockReturnValue({ canBook: true, canManageResources: false });
    access.canManageBooking.mockReturnValue(true);
    access.canDecide.mockReturnValue(false);
    access.filterActiveUserIds.mockResolvedValue([]);
    access.resolveApprovalManagerUserIds.mockResolvedValue([]);
    resourcesRepo.findById.mockResolvedValue({ id: RES_1, typeId: TYPE_ID, status: 'available' });
    resourcesRepo.findAll.mockResolvedValue([]);
    typesRepo.findById.mockResolvedValue({
      id: TYPE_ID,
      allowOpenEnded: false,
      requiresApproval: false,
      accessJson: DEFAULT_RESOURCE_TYPE_ACCESS,
      formJson: { fields: [] },
      linkedResourceTypeId: null,
      linkedResourceOptional: true,
      archivedAt: null,
    });
    resourcesRepo.lockByIdsForUpdate.mockResolvedValue([
      { id: RES_1, quantity: 1, status: 'available', owner_user_id: null },
      { id: RES_2, quantity: 1, status: 'available', owner_user_id: null },
    ]);
    bookingsRepo.lockBookingsForUpdate.mockResolvedValue([]);
    bookingsRepo.shiftSlotsTemporarily.mockResolvedValue(undefined);
    bookingsRepo.findBusyInRange.mockResolvedValue([]);
    bookingsRepo.batchUpdateBookings.mockResolvedValue(undefined);
    bookingsRepo.cancelManyByIds.mockResolvedValue(undefined);
    bookingsRepo.createManyBookings.mockResolvedValue(undefined);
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
      typesRepo as never,
      access as never,
      presenter as never,
      txRunner as never,
      events as never,
      cfRegistry as never,
    );
  });

  it('update проверяет 404, связанную бронь, статус, смену типа, права, ресурс и бессрочность', async () => {
    bookingsRepo.findById.mockResolvedValueOnce(null);
    await expect(service.update(makeUser(), BOOKING_ID, { title: 'А' })).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });

    bookingsRepo.findById.mockResolvedValueOnce(makeBooking({ linkedParentBookingId: 'p1' }));
    await expect(service.update(makeUser(), BOOKING_ID, {})).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_LINKED_BOOKING_MANAGED_BY_PARENT,
    });

    bookingsRepo.findById.mockResolvedValue(makeBooking({ status: 'cancelled' }));
    await expect(service.update(makeUser(), BOOKING_ID, {})).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_BOOKING_INVALID_STATE,
    });

    // Перенос брони на ресурс другого типа запрещён (security-access #1).
    bookingsRepo.findById.mockResolvedValue(makeBooking());
    resourcesRepo.findById.mockResolvedValueOnce({
      id: RES_2,
      typeId: OTHER_TYPE_ID,
      status: 'available',
    });
    await expect(
      service.update(makeUser(), BOOKING_ID, { resourceId: RES_2 }),
    ).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });

    access.canManageBooking.mockReturnValueOnce(false);
    await expect(service.update(makeUser(), BOOKING_ID, {})).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });

    resourcesRepo.lockByIdsForUpdate.mockResolvedValueOnce([
      { id: RES_1, quantity: 1, status: 'maintenance', owner_user_id: null },
    ]);
    await expect(service.update(makeUser(), BOOKING_ID, {})).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_UNAVAILABLE,
    });

    await expect(service.update(makeUser(), BOOKING_ID, { endsAt: null })).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_OPEN_ENDED_NOT_ALLOWED,
    });
  });

  it('update обновляет серию (following/all), дочернюю бронь и customFields', async () => {
    const child = {
      id: CHILD_ID,
      resourceId: RES_2,
      status: 'confirmed',
      resource: {
        name: 'Водитель',
        ownerUserId: null,
        type: { accessJson: DEFAULT_RESOURCE_TYPE_ACCESS, requiresApproval: false },
      },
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
    expect(bookingsRepo.findSeriesTargets).toHaveBeenCalledTimes(3);
    expect(bookingsRepo.batchUpdateBookings).toHaveBeenCalledTimes(2);
    expect(cfRegistry.prepareUpdate).toHaveBeenCalledTimes(1);
    expect(events.emit).toHaveBeenCalledWith(
      txObj,
      RESOURCE_EVENTS.BOOKING_UPDATED,
      expect.any(Object),
      expect.any(Object),
    );
  });

  it('update поддерживает снятие связанной брони (`withLinked: false`)', async () => {
    const child = {
      id: CHILD_ID,
      resourceId: RES_2,
      status: 'confirmed',
      resource: {
        name: 'Водитель',
        ownerUserId: null,
        type: { accessJson: DEFAULT_RESOURCE_TYPE_ACCESS, requiresApproval: false },
      },
    };
    const row = makeBooking({ linkedChildBookings: [child] });
    bookingsRepo.findById.mockResolvedValue(row);
    typesRepo.findById.mockResolvedValue({
      id: TYPE_ID,
      allowOpenEnded: false,
      accessJson: DEFAULT_RESOURCE_TYPE_ACCESS,
      formJson: { fields: [] },
      linkedResourceTypeId: OTHER_TYPE_ID,
      linkedResourceOptional: true,
      archivedAt: null,
    });

    await service.update(makeUser(), BOOKING_ID, { withLinked: false });
    expect(bookingsRepo.cancelManyByIds).toHaveBeenCalledWith([CHILD_ID], txObj);
  });

  it('update обрабатывает конфликт слота, 23P01 и неверный интервал', async () => {
    const row = makeBooking({
      linkedChildBookings: [
        {
          id: CHILD_ID,
          resourceId: RES_2,
          status: 'confirmed',
          resource: {
            ownerUserId: null,
            type: { accessJson: DEFAULT_RESOURCE_TYPE_ACCESS, requiresApproval: false },
          },
        },
      ],
    });
    bookingsRepo.findById.mockResolvedValue(row);

    await expect(
      service.update(makeUser(), BOOKING_ID, {
        startsAt: '2026-12-10T10:00:00.000Z',
        endsAt: '2026-12-10T09:00:00.000Z',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });

    bookingsRepo.findBusyInRange.mockResolvedValueOnce([
      { resourceId: RES_1, startsAt: row.startsAt, endsAt: row.endsAt, slotIndex: 0 },
    ]);
    await expect(service.update(makeUser(), BOOKING_ID, { title: 'Х' })).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_BOOKING_CONFLICT,
    });

    bookingsRepo.findBusyInRange.mockResolvedValueOnce([
      { resourceId: RES_2, startsAt: row.startsAt, endsAt: row.endsAt, slotIndex: 0 },
    ]);
    await expect(service.update(makeUser(), BOOKING_ID, { title: 'Х' })).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_BOOKING_CONFLICT,
    });

    bookingsRepo.batchUpdateBookings.mockRejectedValueOnce({ code: '23P01' });
    await expect(service.update(makeUser(), BOOKING_ID, { title: 'Х' })).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_BOOKING_CONFLICT,
    });
  });
});
