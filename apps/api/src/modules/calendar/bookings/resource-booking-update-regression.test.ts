import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_RESOURCE_TYPE_ACCESS,
  ErrorCode,
  RESOURCE_EVENTS,
  type AuthUser,
} from '@nodus/contracts';

import { ResourceBookingUpdateService } from './resource-booking-update.service.js';
import { ResourceBookingsService } from './resource-bookings.service.js';

/** Идентификаторы для регрессионных тестов Волны 2 (#470). */
const USER_ID = '00000000-0000-4000-8000-000000000001';
const OWNER_B = '00000000-0000-4000-8000-000000000009';
const DRIVER_OWNER = '00000000-0000-4000-8000-000000000010';
const TYPE_CAR = '00000000-0000-4000-8000-000000000011';
const TYPE_DRIVER = '00000000-0000-4000-8000-000000000012';
const CAR_A = '00000000-0000-4000-8000-000000000101';
const CAR_B = '00000000-0000-4000-8000-000000000102';
const DRIVER_1 = '00000000-0000-4000-8000-000000000103';
const B_1 = '00000000-0000-4000-8000-000000000201';
const B_2 = '00000000-0000-4000-8000-000000000202';

/** Фабрика обычного сотрудника без прав менеджера. */
const makeUser = (): AuthUser => ({
  id: USER_ID,
  email: 'u@nodus.test',
  displayName: 'Сотрудник',
  permissions: [],
});

/** Фабрика записи типа ресурса для регрессионных тестов. */
function makeType(id: string, patch: Record<string, unknown> = {}) {
  return {
    id,
    allowOpenEnded: true,
    requiresApproval: false,
    accessJson: DEFAULT_RESOURCE_TYPE_ACCESS,
    formJson: { fields: [] },
    linkedResourceTypeId: null,
    linkedResourceOptional: true,
    archivedAt: null,
    ...patch,
  };
}

/** Фабрика бронирования для регрессионных сценариев `PATCH`. */
function makeBooking(patch: Record<string, unknown> = {}) {
  return {
    id: B_1,
    resourceId: CAR_A,
    seriesId: null,
    linkedParentBookingId: null,
    holderUserId: USER_ID,
    createdById: USER_ID,
    title: 'Поездка',
    comment: null,
    startsAt: new Date('2026-12-20T09:00:00.000Z'),
    endsAt: new Date('2026-12-20T10:00:00.000Z'),
    slotIndex: 0,
    status: 'confirmed',
    hideDetails: false,
    customFields: {},
    decidedById: OWNER_B,
    decidedAt: new Date('2026-12-19T08:00:00.000Z'),
    decisionReason: null,
    resource: {
      id: CAR_A,
      name: 'Авто А',
      typeId: TYPE_CAR,
      ownerUserId: USER_ID,
      type: {
        id: TYPE_CAR,
        accessJson: DEFAULT_RESOURCE_TYPE_ACCESS,
        formJson: { fields: [] },
        requiresApproval: false,
        allowOpenEnded: true,
        linkedResourceTypeId: TYPE_DRIVER,
        linkedResourceOptional: true,
        archivedAt: null,
      },
    },
    linkedChildBookings: [],
    ...patch,
  };
}

describe('Регрессии бронирований Волны 2 (#470)', () => {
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
  const cfRegistry = { prepareUpdate: vi.fn(), prepareCreate: vi.fn() };
  let updateService: ResourceBookingUpdateService;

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
    access.filterActiveUserIds.mockResolvedValue([DRIVER_OWNER]);
    access.resolveApprovalManagerUserIds.mockResolvedValue([]);
    bookingsRepo.findBusyInRange.mockResolvedValue([]);
    bookingsRepo.lockBookingsForUpdate.mockResolvedValue([]);
    bookingsRepo.shiftSlotsTemporarily.mockResolvedValue(undefined);
    bookingsRepo.batchUpdateBookings.mockResolvedValue(undefined);
    bookingsRepo.cancelManyByIds.mockResolvedValue(undefined);
    bookingsRepo.createManyBookings.mockResolvedValue(undefined);
    presenter.presentOne.mockImplementation(async (row: { id: string }) => ({ id: row.id }));
    events.emit.mockResolvedValue(undefined);
    updateService = new ResourceBookingUpdateService(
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

  it('сохраняет индивидуальные resourceId для вхождений серии any_in_type при PATCH без resourceId', async () => {
    const b1 = makeBooking({ id: B_1, seriesId: 's1', resourceId: CAR_A });
    const b2 = makeBooking({
      id: B_2,
      seriesId: 's1',
      resourceId: CAR_B,
      startsAt: new Date('2026-12-21T09:00:00.000Z'),
      endsAt: new Date('2026-12-21T10:00:00.000Z'),
    });
    bookingsRepo.findById.mockResolvedValue(b1);
    bookingsRepo.findSeriesTargets.mockResolvedValue([b1, b2]);
    typesRepo.findById.mockResolvedValue(makeType(TYPE_CAR));
    resourcesRepo.lockByIdsForUpdate.mockResolvedValue([
      { id: CAR_A, quantity: 1, status: 'available', owner_user_id: USER_ID },
      { id: CAR_B, quantity: 1, status: 'available', owner_user_id: OWNER_B },
    ]);

    await updateService.update(makeUser(), B_1, { scope: 'all', title: 'Обновлено' });

    const [updatedParents] = bookingsRepo.batchUpdateBookings.mock.calls[0]!;
    expect(updatedParents).toEqual([
      expect.objectContaining({ id: B_1, resourceId: CAR_A, title: 'Обновлено' }),
      expect.objectContaining({ id: B_2, resourceId: CAR_B, title: 'Обновлено' }),
    ]);
  });

  it('переводит confirmed-бронь в pending и запрашивает согласование при добавлении водителя с requiresApproval', async () => {
    const row = makeBooking();
    const pendingFresh = makeBooking({
      status: 'pending',
      linkedChildBookings: [
        {
          id: 'child-1',
          resourceId: DRIVER_1,
          status: 'pending',
          resource: {
            name: 'Водитель',
            ownerUserId: DRIVER_OWNER,
            type: { accessJson: DEFAULT_RESOURCE_TYPE_ACCESS, requiresApproval: true },
          },
        },
      ],
    });
    bookingsRepo.findById
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce(pendingFresh);
    typesRepo.findById.mockImplementation(async (id: string) =>
      id === TYPE_CAR
        ? makeType(TYPE_CAR, { allowOpenEnded: false, linkedResourceTypeId: TYPE_DRIVER })
        : makeType(TYPE_DRIVER, { allowOpenEnded: false, requiresApproval: true }),
    );
    resourcesRepo.findById.mockResolvedValue({
      id: DRIVER_1,
      typeId: TYPE_DRIVER,
      status: 'available',
    });
    resourcesRepo.lockByIdsForUpdate.mockResolvedValue([
      { id: CAR_A, quantity: 1, status: 'available', owner_user_id: USER_ID },
      { id: DRIVER_1, quantity: 1, status: 'available', owner_user_id: DRIVER_OWNER },
    ]);

    await updateService.update(makeUser(), B_1, { withLinked: true, linkedResourceId: DRIVER_1 });

    const [updatedParents] = bookingsRepo.batchUpdateBookings.mock.calls[0]!;
    expect(updatedParents[0]).toMatchObject({
      id: B_1,
      status: 'pending',
      decidedById: null,
      decidedAt: null,
    });
    const [createdChildren] = bookingsRepo.createManyBookings.mock.calls[0]!;
    expect(createdChildren[0]).toMatchObject({ resourceId: DRIVER_1, status: 'pending' });
    expect(events.emit).toHaveBeenCalledWith(
      txObj,
      RESOURCE_EVENTS.BOOKING_UPDATED,
      expect.objectContaining({
        approvalRequested: true,
        approvalManagerUserIds: [DRIVER_OWNER],
      }),
      expect.any(Object),
    );
  });

  it('запрещает перевод повторяющейся брони в бессрочную (endsAt: null) и смену времени без canBook', async () => {
    const seriesRow = makeBooking({ seriesId: 's1' });
    bookingsRepo.findById.mockResolvedValue(seriesRow);
    typesRepo.findById.mockResolvedValue(makeType(TYPE_CAR));
    resourcesRepo.lockByIdsForUpdate.mockResolvedValue([
      { id: CAR_A, quantity: 1, status: 'available', owner_user_id: OWNER_B },
    ]);

    await expect(updateService.update(makeUser(), B_1, { endsAt: null })).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });

    // Сотруднику с отозванным canBook запрещено двигать время существующей брони.
    access.viewerFor.mockReturnValue({ canBook: false, canManageResources: false });
    await expect(
      updateService.update(makeUser(), B_1, { startsAt: '2026-12-22T09:00:00.000Z' }),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

    // Сотруднику с отозванным canBook запрещён перенос 2-го вхождения серии any_in_type (scope: 'all', resourceId = CAR_A).
    const b1 = makeBooking({ id: B_1, seriesId: 's1', resourceId: CAR_A });
    const b2 = makeBooking({ id: B_2, seriesId: 's1', resourceId: CAR_B });
    bookingsRepo.findById.mockResolvedValue(b1);
    bookingsRepo.findSeriesTargets.mockResolvedValue([b1, b2]);
    resourcesRepo.findById.mockResolvedValue({ id: CAR_A, typeId: TYPE_CAR, status: 'available' });
    resourcesRepo.lockByIdsForUpdate.mockResolvedValue([
      { id: CAR_A, quantity: 1, status: 'available', owner_user_id: OWNER_B },
      { id: CAR_B, quantity: 1, status: 'available', owner_user_id: OWNER_B },
    ]);
    await expect(
      updateService.update(makeUser(), B_1, { scope: 'all', resourceId: CAR_A }),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

    // При сдвиге времени в mode='keep' проверяется canBook связанного типа из activeChild.resource.type.
    const withChild = makeBooking({
      linkedChildBookings: [
        {
          id: 'child-1',
          resourceId: DRIVER_1,
          status: 'confirmed',
          resource: {
            name: 'Водитель',
            ownerUserId: DRIVER_OWNER,
            type: { accessJson: { book: { mode: 'restricted' } }, requiresApproval: true },
          },
        },
      ],
    });
    bookingsRepo.findById.mockResolvedValue(withChild);
    resourcesRepo.lockByIdsForUpdate.mockResolvedValue([
      { id: CAR_A, quantity: 1, status: 'available', owner_user_id: USER_ID },
      { id: DRIVER_1, quantity: 1, status: 'available', owner_user_id: DRIVER_OWNER },
    ]);
    access.viewerFor.mockImplementation((acc: { book?: { mode?: string } }) =>
      acc?.book?.mode === 'restricted'
        ? { canBook: false, canManageResources: false }
        : { canBook: true, canManageResources: false },
    );
    await expect(
      updateService.update(makeUser(), B_1, { startsAt: '2026-12-22T09:00:00.000Z' }),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
  });

  it('ResourceBookingsService.create возвращает VALIDATION_FAILED при 0 вхождений повторения', async () => {
    const createService = new ResourceBookingsService(
      bookingsRepo as never,
      resourcesRepo as never,
      {} as never,
      access as never,
      presenter as never,
      txRunner as never,
      events as never,
      cfRegistry as never,
    );
    await expect(
      createService.create(makeUser(), {
        selection: { mode: 'resource', resourceId: CAR_A },
        startsAt: '2026-12-19T09:00:00.000Z', // суббота
        endsAt: '2026-12-19T10:00:00.000Z',
        title: 'Выходной',
        recurrence: { frequency: 'weekdays', interval: 1, until: '2026-12-20T23:59:59.000Z' },
      }),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    expect(txRunner.runRetryable).not.toHaveBeenCalled();
  });
});
