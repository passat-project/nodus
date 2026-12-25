import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_RESOURCE_TYPE_ACCESS, ErrorCode } from '@nodus/contracts';

import {
  collectRemovedOwnersAfterUpdate,
  hasUnlockedBookingTargets,
  resolveApprovalManagersForBookingIds,
  resolvePendingApprovalManagers,
  resolvePendingApprovalManagersForMany,
} from './booking-approval.helper.js';
import { resolveUpdateStatusAndLinkedAccess } from './booking-batch-update.helper.js';
import { BookingPresenterService } from './booking-presenter.service.js';

const U_HOLDER = '00000000-0000-4000-8000-000000000001';
const U_OWNER_1 = '00000000-0000-4000-8000-000000000002';
const U_OWNER_2 = '00000000-0000-4000-8000-000000000003';
const U_DRIVER_1 = '00000000-0000-4000-8000-000000000004';
const U_DRIVER_2 = '00000000-0000-4000-8000-000000000005';
const U_ADMIN = '00000000-0000-4000-8000-000000000006';
const RES_CAR = '00000000-0000-4000-8000-000000000101';
const RES_DRV_1 = '00000000-0000-4000-8000-000000000102';
const RES_DRV_2 = '00000000-0000-4000-8000-000000000103';
const B_1 = '00000000-0000-4000-8000-000000000201';
const B_2 = '00000000-0000-4000-8000-000000000202';
const B_CHILD = '00000000-0000-4000-8000-000000000203';

/** Фабрика записи брони с опциональной активной дочерней бронью. */
function makeBookingRow(patch: Record<string, unknown> = {}) {
  return {
    id: B_1,
    resourceId: RES_CAR,
    seriesId: null,
    eventId: null,
    linkedParentBookingId: null,
    holderUserId: U_HOLDER,
    createdById: U_HOLDER,
    title: 'Секретный выезд',
    comment: 'Комментарий',
    startsAt: new Date('2026-12-26T09:00:00.000Z'),
    endsAt: new Date('2026-12-26T11:00:00.000Z'),
    slotIndex: 0,
    status: 'pending',
    hideDetails: false,
    customFields: {},
    decidedById: null,
    decidedAt: null,
    decisionReason: null,
    returnedAt: null,
    returnedById: null,
    createdAt: new Date('2026-12-25T08:00:00.000Z'),
    updatedAt: new Date('2026-12-25T08:00:00.000Z'),
    series: null,
    linkedParentBooking: null,
    linkedChildBookings: [],
    resource: {
      id: RES_CAR,
      name: 'Авто 1',
      typeId: '00000000-0000-4000-8000-000000000011',
      color: null,
      ownerUserId: U_OWNER_1,
      type: {
        id: '00000000-0000-4000-8000-000000000011',
        color: 'blue',
        requiresApproval: true,
        accessJson: DEFAULT_RESOURCE_TYPE_ACCESS,
      },
    },
    ...patch,
  };
}

describe('booking-approval.helper & booking-batch-update regressions', () => {
  it('resolveUpdateStatusAndLinkedAccess включает cancel в linkedChanged, требует права и пересчитывает confirmed и pending', () => {
    const access = {
      viewerFor: vi.fn().mockReturnValue({ canBook: true, canManageResources: false }),
      canDecide: vi.fn().mockReturnValue(false),
    };
    const child = {
      id: B_CHILD,
      resourceId: RES_DRV_1,
      status: 'confirmed',
      resource: {
        ownerUserId: U_DRIVER_1,
        type: { requiresApproval: true, accessJson: DEFAULT_RESOURCE_TYPE_ACCESS },
      },
    };
    const item = makeBookingRow({ status: 'confirmed', linkedChildBookings: [child] });
    const itemRow = { id: RES_CAR, quantity: 1, status: 'available', owner_user_id: U_OWNER_1 };

    // Чужой локальный владелец без manageResources не может снять водителя (withLinked: false).
    expect(() =>
      resolveUpdateStatusAndLinkedAccess({
        item: item as never,
        activeChild: child as never,
        itemRow,
        resChanged: false,
        timeChanged: false,
        linkedAction: { kind: 'cancel', childId: B_CHILD },
        linkedIntent: { mode: 'remove', linkedType: null, linkedViewer: null },
        targetType: { requiresApproval: true },
        targetViewer: { canBook: true, canManageResources: false },
        actor: {
          userId: U_OWNER_1,
          departmentId: null,
          departmentIds: [],
          roleIds: [],
          canManageAll: false,
        },
        access: access as never,
        lockedMap: new Map([[RES_CAR, itemRow]]),
      }),
    ).toThrow(expect.objectContaining({ code: ErrorCode.FORBIDDEN }));

    // Держатель снимает водителя с подтверждённой брони авто с requiresApproval → сброс в pending + notifyApproval.
    const resReset = resolveUpdateStatusAndLinkedAccess({
      item: item as never,
      activeChild: child as never,
      itemRow,
      resChanged: false,
      timeChanged: false,
      linkedAction: { kind: 'cancel', childId: B_CHILD },
      linkedIntent: { mode: 'remove', linkedType: null, linkedViewer: null },
      targetType: { requiresApproval: true },
      targetViewer: { canBook: true, canManageResources: false },
      actor: {
        userId: U_HOLDER,
        departmentId: null,
        departmentIds: [],
        roleIds: [],
        canManageAll: false,
      },
      access: access as never,
      lockedMap: new Map([[RES_CAR, itemRow]]),
    });
    expect(resReset).toEqual({ nextStatus: 'pending', resetDecision: true, notifyApproval: true });

    // Снятие водителя (единственного с requiresApproval) с pending-брони переводит её в confirmed.
    const resConfirm = resolveUpdateStatusAndLinkedAccess({
      item: makeBookingRow({ status: 'pending', linkedChildBookings: [child] }) as never,
      activeChild: child as never,
      itemRow,
      resChanged: false,
      timeChanged: false,
      linkedAction: { kind: 'cancel', childId: B_CHILD },
      linkedIntent: { mode: 'remove', linkedType: null, linkedViewer: null },
      targetType: { requiresApproval: false },
      targetViewer: { canBook: true, canManageResources: false },
      actor: {
        userId: U_HOLDER,
        departmentId: null,
        departmentIds: [],
        roleIds: [],
        canManageAll: false,
      },
      access: access as never,
      lockedMap: new Map([[RES_CAR, itemRow]]),
    });
    expect(resConfirm).toEqual({
      nextStatus: 'confirmed',
      resetDecision: false,
      notifyApproval: false,
    });
  });

  it('resolvePendingApprovalManagers пересекает правомочных при requiresApproval на обоих контурах (пустое пересечение -> [])', async () => {
    const child = {
      id: B_CHILD,
      resourceId: RES_DRV_1,
      status: 'pending',
      resource: {
        ownerUserId: U_DRIVER_1,
        type: { requiresApproval: true, accessJson: DEFAULT_RESOURCE_TYPE_ACCESS },
      },
    };
    const row = makeBookingRow({ status: 'pending', linkedChildBookings: [child] });
    const access = {
      filterActiveUserIds: vi.fn(async (ids: string[]) => ids),
      resolveApprovalManagerUserIds: vi
        .fn()
        .mockResolvedValueOnce([U_OWNER_1])
        .mockResolvedValueOnce([U_DRIVER_1]),
      resolveManageAllUserIds: vi.fn().mockResolvedValue([U_ADMIN]),
    };

    // Нет общего правомочного на оба контура -> [] для fallback на calendar.manage_all.
    const empty = await resolvePendingApprovalManagers({
      first: row as never,
      type: { requiresApproval: true, accessJson: DEFAULT_RESOURCE_TYPE_ACCESS },
      linkedType: { requiresApproval: true, accessJson: DEFAULT_RESOURCE_TYPE_ACCESS },
      access: access as never,
      tx: {} as never,
    });
    expect(empty).toEqual([]);

    // Если есть общий менеджер на обоих контурах — возвращается именно пересечение.
    access.resolveApprovalManagerUserIds
      .mockResolvedValueOnce([U_OWNER_1, U_ADMIN])
      .mockResolvedValueOnce([U_DRIVER_1, U_ADMIN]);
    const intersection = await resolvePendingApprovalManagers({
      first: row as never,
      type: { requiresApproval: true, accessJson: DEFAULT_RESOURCE_TYPE_ACCESS },
      linkedType: { requiresApproval: true, accessJson: DEFAULT_RESOURCE_TYPE_ACCESS },
      access: access as never,
      tx: {} as never,
    });
    expect(intersection).toEqual([U_ADMIN]);
  });

  it('resolvePendingApprovalManagersForMany и resolveApprovalManagersForBookingIds собирают всех согласующих серии any_in_type', async () => {
    const row1 = makeBookingRow({
      id: B_1,
      status: 'pending',
      resource: { ...makeBookingRow().resource, ownerUserId: U_OWNER_1 },
    });
    const row2 = makeBookingRow({
      id: B_2,
      status: 'pending',
      resource: { ...makeBookingRow().resource, ownerUserId: U_OWNER_2 },
    });
    const access = {
      filterActiveUserIds: vi.fn(async (ids: string[]) => ids),
      resolveApprovalManagerUserIds: vi.fn().mockResolvedValue([]),
      resolveManageAllUserIds: vi.fn().mockResolvedValue([U_ADMIN]),
    };
    const managers = await resolvePendingApprovalManagersForMany({
      rows: [row1 as never, row2 as never],
      type: { requiresApproval: true, accessJson: DEFAULT_RESOURCE_TYPE_ACCESS },
      linkedType: null,
      access: access as never,
      tx: {} as never,
    });
    expect(managers).toEqual([U_OWNER_1, U_OWNER_2]);

    const bookingsRepo = {
      findById: vi.fn(),
      findByIds: vi.fn().mockResolvedValue([row1, row2]),
    };
    const byIds = await resolveApprovalManagersForBookingIds({
      pendingIds: [B_1, B_2],
      firstRow: row1 as never,
      bookingsRepo: bookingsRepo as never,
      type: { requiresApproval: true, accessJson: DEFAULT_RESOURCE_TYPE_ACCESS },
      linkedType: null,
      access: access as never,
      tx: {} as never,
    });
    expect(byIds).toEqual([U_OWNER_1, U_OWNER_2]);
  });

  it('collectRemovedOwnersAfterUpdate и hasUnlockedBookingTargets корректно ловят снятых водителей и незалоченные строки', () => {
    const child = {
      id: B_CHILD,
      resourceId: RES_DRV_1,
      status: 'confirmed',
      resource: { ownerUserId: U_DRIVER_1, type: { requiresApproval: false, accessJson: {} } },
    };
    const removed = collectRemovedOwnersAfterUpdate(
      [
        {
          item: makeBookingRow() as never,
          activeChild: child as never,
          resourceId: RES_CAR,
          nextStart: new Date(),
          nextEnd: new Date(),
          primarySlot: 0,
          nextStatus: 'confirmed',
          resetDecision: false,
          notifyApproval: false,
          linkedAction: { kind: 'update', childId: B_CHILD, resourceId: RES_DRV_2, slot: 0 },
        },
      ],
      makeBookingRow() as never,
      new Map([[RES_DRV_2, { owner_user_id: U_DRIVER_2 }]]),
    );
    expect(removed).toEqual([U_DRIVER_1]);

    const unlocked = hasUnlockedBookingTargets({
      lockedResourceIds: new Set([RES_CAR]),
      lockedBookingIds: new Set([B_1]),
      targets: [makeBookingRow({ linkedChildBookings: [child] }) as never],
    });
    expect(unlocked).toBe(true);
  });

  it('BookingPresenterService скрывает детали отменённой дочерней брони при hideDetails=true у родителя', async () => {
    const access = {
      resolveActor: vi.fn().mockResolvedValue({
        userId: '00000000-0000-4000-8000-000000000099',
        departmentId: null,
        departmentIds: [],
        roleIds: [],
        canManageAll: false,
      }),
      viewerFor: vi.fn().mockReturnValue({ canBook: true, canManageResources: false }),
      canSeeRowDetails: vi.fn().mockReturnValue(false),
      canManageBooking: vi.fn().mockReturnValue(false),
      canDecide: vi.fn().mockReturnValue(false),
      canSeeDetails: vi.fn().mockReturnValue(false),
    };
    const presenter = new BookingPresenterService(
      access as never,
      {} as never,
      {} as never,
      { findRefs: vi.fn().mockResolvedValue([]) } as never,
      { refsMany: vi.fn().mockResolvedValue([]) } as never,
    );
    const cancelledChild = makeBookingRow({
      id: B_CHILD,
      status: 'cancelled',
      hideDetails: false,
      linkedParentBookingId: B_1,
      linkedParentBooking: {
        id: B_1,
        resourceId: RES_CAR,
        holderUserId: U_HOLDER,
        createdById: U_HOLDER,
        title: 'Секретно',
        hideDetails: true,
        resource: { name: 'Авто 1', ownerUserId: U_OWNER_1, type: { accessJson: {} } },
      },
    });
    const [dto] = await presenter.presentMany([cancelledChild as never], {
      id: '00000000-0000-4000-8000-000000000099',
      email: 'x@t',
      displayName: 'X',
      permissions: [],
    });
    expect(dto!.detailsHidden).toBe(true);
    expect(dto!.hideDetails).toBe(true);
    expect(dto!.title).toBeNull();
    expect(dto!.comment).toBeNull();
  });
});
