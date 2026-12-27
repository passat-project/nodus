import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_RESOURCE_TYPE_ACCESS,
  type AuthUser,
  type ResourceAccessActor,
} from '@nodus/contracts';

import { BookingPresenterService } from './booking-presenter.service.js';

const USER_ID = '00000000-0000-4000-8000-000000000001';
const OTHER_ID = '00000000-0000-4000-8000-000000000002';
const TYPE_1 = '00000000-0000-4000-8000-000000000011';
const RES_1 = '00000000-0000-4000-8000-000000000101';
const RES_2 = '00000000-0000-4000-8000-000000000102';

const USER: AuthUser = { id: USER_ID, email: 'u@nodus.test', displayName: 'Тест', permissions: [] };
const ACTOR: ResourceAccessActor = {
  userId: USER_ID,
  departmentId: null,
  roleIds: [],
  canManageAll: false,
};

/** Регрессионные тесты `BookingPresenterService` на отменённую дочернюю бронь водителя (#1917). */
describe('BookingPresenterService — отменённая дочерняя бронь (#1917)', () => {
  const access = {
    resolveActor: vi.fn(),
    viewerFor: vi.fn(),
    canSeeRowDetails: vi.fn(),
    canManageBooking: vi.fn(),
    canDecide: vi.fn(),
  };
  const users = { findRefs: vi.fn() };
  let presenter: BookingPresenterService;

  beforeEach(() => {
    vi.clearAllMocks();
    access.resolveActor.mockResolvedValue(ACTOR);
    access.viewerFor.mockReturnValue({ canBook: true, canManageResources: false });
    access.canSeeRowDetails.mockReturnValue(true);
    access.canManageBooking.mockReturnValue(true);
    users.findRefs.mockResolvedValue([{ id: USER_ID, displayName: 'Я', avatarUrl: null }]);
    presenter = new BookingPresenterService(
      access as never,
      { findOverlappingActive: vi.fn(), findBusyInRange: vi.fn() } as never,
      { findAll: vi.fn() } as never,
      users as never,
      { refsMany: vi.fn() } as never,
    );
  });

  it('не возвращает отменённую (cancelled) дочернюю бронь водителя в linkedChildBooking активной брони авто', async () => {
    const now = new Date('2026-12-01T08:00:00.000Z');
    const row = {
      id: 'b-car-1',
      resourceId: RES_1,
      seriesId: null,
      eventId: null,
      linkedParentBookingId: null,
      holderUserId: USER_ID,
      createdById: USER_ID,
      title: 'Выезд на объект',
      comment: null,
      startsAt: new Date('2026-12-10T08:00:00.000Z'),
      endsAt: new Date('2026-12-10T10:00:00.000Z'),
      slotIndex: 0,
      status: 'confirmed',
      hideDetails: false,
      customFields: {},
      decidedById: null,
      decidedAt: null,
      decisionReason: null,
      returnedAt: null,
      returnedById: null,
      createdAt: now,
      updatedAt: now,
      resource: {
        id: RES_1,
        name: 'Škoda Octavia',
        typeId: TYPE_1,
        color: null,
        ownerUserId: null,
        type: {
          id: TYPE_1,
          accessJson: DEFAULT_RESOURCE_TYPE_ACCESS,
          color: 'blue',
          formJson: {},
          requiresApproval: false,
        },
      },
      series: null,
      linkedParentBooking: null,
      linkedChildBookings: [
        {
          id: 'b-driver-cancelled',
          resourceId: RES_2,
          status: 'cancelled',
          resource: {
            name: 'Водитель Петров',
            ownerUserId: OTHER_ID,
            type: { accessJson: DEFAULT_RESOURCE_TYPE_ACCESS, requiresApproval: false },
          },
        },
      ],
    };

    const dto = await presenter.presentOne(row as never, USER);
    expect(dto.linkedChildBooking).toBeNull();
  });
});
