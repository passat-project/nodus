import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, type AuthUser, type ResourceAccessActor } from '@nodus/contracts';

import { BookingAvailabilityService } from './booking-availability.service.js';

/** Идентификаторы тестовых сущностей. */
const USER_ID = '00000000-0000-4000-8000-000000000001';
const TYPE_1 = '00000000-0000-4000-8000-000000000011';
const TYPE_2 = '00000000-0000-4000-8000-000000000012';
const RES_1 = '00000000-0000-4000-8000-000000000101';
const RES_2 = '00000000-0000-4000-8000-000000000102';

/** Фабрика авторизованного пользователя и актёра. */
const makeUser = (): AuthUser => ({
  id: USER_ID,
  email: 'u@nodus.test',
  displayName: 'Тест',
  permissions: [],
});
const makeActor = (canManageAll = false): ResourceAccessActor => ({
  userId: USER_ID,
  departmentId: null,
  roleIds: [],
  canManageAll,
});

describe('BookingAvailabilityService', () => {
  const bookingsRepo = {
    findOverlappingActive: vi.fn(),
    findBusyInRange: vi.fn(),
    findActiveChildIds: vi.fn().mockResolvedValue([]),
  };
  const resourcesRepo = { findById: vi.fn(), findAll: vi.fn() };
  const typesRepo = { findById: vi.fn() };
  const access = {
    resolveActor: vi.fn(),
    viewerFor: vi.fn(),
    canSeeDetails: vi.fn(),
    canDecide: vi.fn(),
  };
  const presenter = { buildConflictReport: vi.fn() };
  let service: BookingAvailabilityService;

  beforeEach(() => {
    vi.clearAllMocks();
    access.resolveActor.mockResolvedValue(makeActor());
    service = new BookingAvailabilityService(
      bookingsRepo as never,
      resourcesRepo as never,
      typesRepo as never,
      access as never,
      presenter as never,
    );
  });

  it('resolveCandidates проверяет статусы, архив типа и правила связанного ресурса', async () => {
    resourcesRepo.findById.mockResolvedValueOnce(null);
    await expect(
      service.resolveCandidates({ mode: 'resource', resourceId: RES_1 }, false, null),
    ).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });

    resourcesRepo.findById.mockResolvedValueOnce({
      id: RES_1,
      typeId: TYPE_1,
      status: 'maintenance',
    });
    await expect(
      service.resolveCandidates({ mode: 'resource', resourceId: RES_1 }, false, null),
    ).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_UNAVAILABLE,
    });

    resourcesRepo.findAll.mockResolvedValueOnce([{ id: RES_1 }]);
    typesRepo.findById.mockResolvedValueOnce({ id: TYPE_1, archivedAt: new Date() });
    await expect(
      service.resolveCandidates({ mode: 'any_in_type', typeId: TYPE_1 }, false, null),
    ).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });

    resourcesRepo.findById.mockResolvedValueOnce({
      id: RES_1,
      typeId: TYPE_1,
      status: 'available',
    });
    typesRepo.findById.mockResolvedValueOnce({
      id: TYPE_1,
      archivedAt: null,
      linkedResourceTypeId: TYPE_2,
      linkedResourceOptional: false,
    });
    await expect(
      service.resolveCandidates({ mode: 'resource', resourceId: RES_1 }, false, null),
    ).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });

    resourcesRepo.findById
      .mockResolvedValueOnce({ id: RES_1, typeId: TYPE_1, status: 'available' })
      .mockResolvedValueOnce({ id: RES_2, typeId: 'other-type', status: 'available' });
    typesRepo.findById
      .mockResolvedValueOnce({
        id: TYPE_1,
        archivedAt: null,
        linkedResourceTypeId: TYPE_2,
        linkedResourceOptional: true,
      })
      .mockResolvedValueOnce({ id: TYPE_2, archivedAt: null });
    await expect(
      service.resolveCandidates({ mode: 'resource', resourceId: RES_1 }, true, RES_2),
    ).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });

    resourcesRepo.findById
      .mockResolvedValueOnce({ id: RES_1, typeId: TYPE_1, status: 'available' })
      .mockResolvedValueOnce({ id: RES_2, typeId: TYPE_2, status: 'archived' });
    typesRepo.findById
      .mockResolvedValueOnce({
        id: TYPE_1,
        archivedAt: null,
        linkedResourceTypeId: TYPE_2,
        linkedResourceOptional: true,
      })
      .mockResolvedValueOnce({ id: TYPE_2, archivedAt: null });
    await expect(
      service.resolveCandidates({ mode: 'resource', resourceId: RES_1 }, true, RES_2),
    ).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_UNAVAILABLE,
    });

    resourcesRepo.findById.mockResolvedValueOnce({
      id: RES_1,
      typeId: TYPE_1,
      status: 'available',
    });
    typesRepo.findById
      .mockResolvedValueOnce({
        id: TYPE_1,
        archivedAt: null,
        linkedResourceTypeId: TYPE_2,
        linkedResourceOptional: true,
      })
      .mockResolvedValueOnce({ id: TYPE_2, archivedAt: null });
    resourcesRepo.findAll.mockResolvedValueOnce([{ id: RES_2 }]);
    const ok = await service.resolveCandidates({ mode: 'resource', resourceId: RES_1 }, true, null);
    expect(ok).toMatchObject({ primaryIds: [RES_1], linkedIds: [RES_2] });
  });

  it('check валидирует интервал, возвращает available=true или отчёт конфликтов', async () => {
    await expect(
      service.check(makeUser(), {
        selection: { mode: 'resource', resourceId: RES_1 },
        startsAt: '2026-12-10T10:00:00.000Z',
        endsAt: '2026-12-10T09:00:00.000Z',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });

    resourcesRepo.findById.mockResolvedValue({ id: RES_1, typeId: TYPE_1, status: 'available' });
    typesRepo.findById.mockResolvedValue({
      id: TYPE_1,
      archivedAt: null,
      linkedResourceTypeId: TYPE_2,
      linkedResourceOptional: true,
    });
    resourcesRepo.findAll.mockResolvedValueOnce([{ id: RES_2 }]).mockResolvedValueOnce([
      { id: RES_1, status: 'available', quantity: 1 },
      { id: RES_2, status: 'available', quantity: 1 },
    ]);
    bookingsRepo.findOverlappingActive.mockResolvedValueOnce([]);
    const ok = await service.check(makeUser(), {
      selection: { mode: 'resource', resourceId: RES_1 },
      startsAt: '2026-12-10T09:00:00.000Z',
      endsAt: '2026-12-10T10:00:00.000Z',
      withLinked: true,
    });
    expect(ok).toEqual({
      available: true,
      selectedResourceId: RES_1,
      selectedLinkedResourceId: RES_2,
      conflicts: [],
      suggestedSlots: [],
    });

    bookingsRepo.findActiveChildIds.mockResolvedValueOnce(['ex-child']);
    resourcesRepo.findAll.mockResolvedValueOnce([{ id: RES_1, status: 'available', quantity: 1 }]);
    bookingsRepo.findOverlappingActive.mockResolvedValueOnce([{ resourceId: RES_1, slotIndex: 0 }]);
    presenter.buildConflictReport.mockResolvedValueOnce({
      conflicts: [{ bookingId: 'b1' }],
      suggestedSlots: [],
    });
    const conflict = await service.check(makeUser(), {
      selection: { mode: 'resource', resourceId: RES_1 },
      startsAt: '2026-12-10T09:00:00.000Z',
      endsAt: null,
      excludeBookingId: 'ex-1',
    });
    expect(bookingsRepo.findOverlappingActive).toHaveBeenCalledWith(
      expect.objectContaining({ excludeBookingIds: ['ex-1', 'ex-child'] }),
    );
    expect(conflict.available).toBe(false);
    expect(conflict.conflicts).toHaveLength(1);
  });
});
