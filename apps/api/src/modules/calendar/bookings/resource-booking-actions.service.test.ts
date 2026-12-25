import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_RESOURCE_TYPE_ACCESS,
  ErrorCode,
  RESOURCE_EVENTS,
  type AuthUser,
} from '@nodus/contracts';

import { ResourceBookingActionsService } from './resource-booking-actions.service.js';
import { ResourceBookingsService } from './resource-bookings.service.js';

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

describe('ResourceBookingActionsService', () => {
  const bookingsRepo = {
    findById: vi.fn(),
    lockBookingsForUpdate: vi.fn(),
    updateBookingLight: vi.fn(),
    findSeriesTargets: vi.fn(),
  };
  const resourcesRepo = {
    lockByIdsForUpdate: vi.fn(),
    cancelBookingsWithChildren: vi.fn(),
  };
  const access = {
    resolveActor: vi.fn(),
    viewerFor: vi.fn(),
    canDecide: vi.fn(),
    canSeeDetails: vi.fn(),
    canManageBooking: vi.fn(),
  };
  const presenter = { presentOne: vi.fn() };
  const txObj = { tag: 'tx' };
  const txRunner = {
    runRetryable: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(txObj)),
  };
  const events = { emit: vi.fn() };
  let service: ResourceBookingActionsService;

  beforeEach(() => {
    vi.clearAllMocks();
    access.resolveActor.mockResolvedValue({
      userId: USER_ID,
      departmentId: null,
      departmentIds: [],
      roleIds: [],
      canManageAll: false,
    });
    access.viewerFor.mockReturnValue({ canBook: true, canManageResources: true });
    access.canDecide.mockReturnValue(true);
    access.canSeeDetails.mockReturnValue(true);
    access.canManageBooking.mockReturnValue(true);
    bookingsRepo.lockBookingsForUpdate.mockResolvedValue([]);
    bookingsRepo.updateBookingLight.mockResolvedValue(undefined);
    resourcesRepo.lockByIdsForUpdate.mockResolvedValue([]);
    resourcesRepo.cancelBookingsWithChildren.mockResolvedValue(1);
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
    bookingsRepo.findById.mockResolvedValue(makeBooking({ status: 'confirmed' }));
    await expect(
      service.decide(makeUser(), BOOKING_ID, { decision: 'approve' }),
    ).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_BOOKING_INVALID_STATE,
    });

    bookingsRepo.findById.mockResolvedValue(makeBooking({ status: 'pending' }));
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
      resource: {
        ownerUserId: null,
        type: { accessJson: DEFAULT_RESOURCE_TYPE_ACCESS, requiresApproval: false },
      },
    };
    bookingsRepo.findById
      .mockResolvedValueOnce(makeBooking({ status: 'pending', linkedChildBookings: [child] }))
      .mockResolvedValueOnce(makeBooking({ status: 'pending', linkedChildBookings: [child] }))
      .mockResolvedValueOnce(makeBooking({ status: 'confirmed', linkedChildBookings: [child] }));
    await service.decide(makeUser(), BOOKING_ID, { decision: 'approve', reason: 'Ок' });
    expect(bookingsRepo.updateBookingLight).toHaveBeenCalledTimes(2);
    expect(events.emit).toHaveBeenCalledWith(
      txObj,
      RESOURCE_EVENTS.BOOKING_STATUS_CHANGED,
      expect.objectContaining({ toStatus: 'confirmed' }),
      expect.any(Object),
    );
  });

  it('returnBooking возвращает только активную бессрочную выдачу и бросает 403/409 для срочных/будущих', async () => {
    bookingsRepo.findById.mockResolvedValue(makeBooking({ endsAt: null }));
    access.canManageBooking.mockReturnValueOnce(false);
    await expect(service.returnBooking(makeUser(), BOOKING_ID)).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });

    bookingsRepo.findById.mockResolvedValue(
      makeBooking({ startsAt: new Date(Date.now() + 600_000), endsAt: null }),
    );
    await expect(service.returnBooking(makeUser(), BOOKING_ID)).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_BOOKING_INVALID_STATE,
    });

    // Срочная бронь с датой окончания не подлежит «возврату» — для неё используется отмена/правка.
    bookingsRepo.findById.mockResolvedValue(
      makeBooking({
        startsAt: new Date(Date.now() - 1_800_000),
        endsAt: new Date(Date.now() + 3_600_000),
      }),
    );
    await expect(service.returnBooking(makeUser(), BOOKING_ID)).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_BOOKING_INVALID_STATE,
    });

    const child = {
      id: CHILD_ID,
      resourceId: RES_2,
      status: 'confirmed',
      resource: {
        ownerUserId: null,
        type: { accessJson: DEFAULT_RESOURCE_TYPE_ACCESS, requiresApproval: false },
      },
    };
    bookingsRepo.findById
      .mockResolvedValueOnce(makeBooking({ endsAt: null, linkedChildBookings: [child] }))
      .mockResolvedValueOnce(makeBooking({ endsAt: null, linkedChildBookings: [child] }))
      .mockResolvedValueOnce(
        makeBooking({ status: 'returned', endsAt: new Date(), linkedChildBookings: [child] }),
      );
    await service.returnBooking(makeUser(), BOOKING_ID);
    expect(bookingsRepo.updateBookingLight).toHaveBeenCalledTimes(2);
    expect(events.emit).toHaveBeenCalledWith(
      txObj,
      RESOURCE_EVENTS.BOOKING_STATUS_CHANGED,
      expect.objectContaining({ status: 'returned' }),
      expect.any(Object),
    );
  });

  it('cancel отменяет одиночную бронь или серию (all) и проверяет 403/409', async () => {
    bookingsRepo.findById.mockResolvedValue(makeBooking({ status: 'returned' }));
    await expect(service.cancel(makeUser(), BOOKING_ID, {})).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_BOOKING_INVALID_STATE,
    });

    bookingsRepo.findById.mockResolvedValue(makeBooking());
    access.canManageBooking.mockReturnValueOnce(false);
    await expect(service.cancel(makeUser(), BOOKING_ID, {})).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });

    const seriesRow = makeBooking({ seriesId: 's1' });
    bookingsRepo.findById.mockResolvedValue(seriesRow);
    bookingsRepo.findSeriesTargets.mockResolvedValue([seriesRow, makeBooking({ id: 'b3' })]);
    resourcesRepo.cancelBookingsWithChildren.mockResolvedValueOnce(2);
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

  it('ResourceBookingsService.create возвращает VALIDATION_FAILED при 0 вхождений повторения', async () => {
    const createService = new ResourceBookingsService(
      bookingsRepo as never,
      resourcesRepo as never,
      {} as never,
      access as never,
      presenter as never,
      txRunner as never,
      events as never,
      {} as never,
      { filterActiveUserIds: vi.fn(async (ids: string[]) => ids) } as never,
    );
    await expect(
      createService.create(makeUser(), {
        selection: { mode: 'resource', resourceId: RES_1 },
        startsAt: '2026-12-19T09:00:00.000Z',
        endsAt: '2026-12-19T10:00:00.000Z',
        title: 'Выходной',
        recurrence: { frequency: 'weekdays', interval: 1, until: '2026-12-20T23:59:59.000Z' },
      }),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    expect(txRunner.runRetryable).not.toHaveBeenCalled();
  });
});
