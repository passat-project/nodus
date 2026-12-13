import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_RESOURCE_TYPE_ACCESS,
  ErrorCode,
  type AuthUser,
  type ResourceAccessActor,
} from '@nodus/contracts';

import { BookingAvailabilityService } from './booking-availability.service.js';
import { BookingPresenterService } from './booking-presenter.service.js';

/** Идентификаторы тестовых сущностей. */
const USER_ID = '00000000-0000-4000-8000-000000000001';
const OTHER_ID = '00000000-0000-4000-8000-000000000002';
const TYPE_1 = '00000000-0000-4000-8000-000000000011';
const TYPE_2 = '00000000-0000-4000-8000-000000000012';
const RES_1 = '00000000-0000-4000-8000-000000000101';
const RES_2 = '00000000-0000-4000-8000-000000000102';
const FIELD_ID = '00000000-0000-4000-8000-0000000000f1';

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
  const bookingsRepo = { findOverlappingActive: vi.fn(), findBusyInRange: vi.fn() };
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
    typesRepo.findById.mockResolvedValueOnce({
      id: TYPE_1,
      archivedAt: null,
      linkedResourceTypeId: TYPE_2,
      linkedResourceOptional: true,
    });
    await expect(
      service.resolveCandidates({ mode: 'resource', resourceId: RES_1 }, true, RES_2),
    ).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });

    resourcesRepo.findById
      .mockResolvedValueOnce({ id: RES_1, typeId: TYPE_1, status: 'available' })
      .mockResolvedValueOnce({ id: RES_2, typeId: TYPE_2, status: 'archived' });
    typesRepo.findById.mockResolvedValueOnce({
      id: TYPE_1,
      archivedAt: null,
      linkedResourceTypeId: TYPE_2,
      linkedResourceOptional: true,
    });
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
    typesRepo.findById.mockResolvedValueOnce({
      id: TYPE_1,
      archivedAt: null,
      linkedResourceTypeId: TYPE_2,
      linkedResourceOptional: true,
    });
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
    expect(conflict.available).toBe(false);
    expect(conflict.conflicts).toHaveLength(1);
  });
});

describe('BookingPresenterService', () => {
  const access = {
    resolveActor: vi.fn(),
    viewerFor: vi.fn(),
    canSeeDetails: vi.fn(),
    canDecide: vi.fn(),
  };
  const bookingsRepo = { findOverlappingActive: vi.fn(), findBusyInRange: vi.fn() };
  const resourcesRepo = { findAll: vi.fn() };
  const users = { findRefs: vi.fn() };
  const cfRegistry = { refsMany: vi.fn() };
  let presenter: BookingPresenterService;

  beforeEach(() => {
    vi.clearAllMocks();
    access.resolveActor.mockResolvedValue(makeActor());
    access.viewerFor.mockReturnValue({ canBook: true, canManageResources: false });
    presenter = new BookingPresenterService(
      access as never,
      bookingsRepo as never,
      resourcesRepo as never,
      users as never,
      cfRegistry as never,
    );
  });

  it('presentMany возвращает [], маскирует hideDetails, фильтрует customFieldRefs и рассчитывает permissions', async () => {
    expect(await presenter.presentMany([], makeUser())).toEqual([]);

    const now = new Date('2026-12-01T08:00:00.000Z');
    const rows = [
      {
        id: 'b1',
        resourceId: RES_1,
        seriesId: 's1',
        eventId: null,
        linkedParentBookingId: null,
        holderUserId: OTHER_ID,
        createdById: OTHER_ID,
        title: 'Секрет',
        comment: 'Коммент',
        startsAt: new Date('2020-01-01T08:00:00.000Z'),
        endsAt: null,
        slotIndex: 0,
        status: 'pending',
        hideDetails: true,
        customFields: { [FIELD_ID]: 'ref-1' },
        decidedById: null,
        decidedAt: null,
        decisionReason: null,
        returnedAt: null,
        returnedById: null,
        createdAt: now,
        updatedAt: now,
        resource: {
          id: RES_1,
          name: 'Авто',
          typeId: TYPE_1,
          color: null,
          ownerUserId: null,
          type: {
            id: TYPE_1,
            accessJson: DEFAULT_RESOURCE_TYPE_ACCESS,
            color: 'blue',
            formJson: {},
          },
        },
        series: { id: 's1', recurrenceJson: { freq: 'daily', interval: 1 } },
        linkedParentBooking: null,
        linkedChildBookings: [
          {
            id: 'b-child',
            resourceId: RES_2,
            status: 'pending',
            resource: { name: 'Водитель', ownerUserId: USER_ID },
          },
        ],
      },
      {
        id: 'b2',
        resourceId: RES_2,
        seriesId: null,
        eventId: null,
        linkedParentBookingId: 'b1',
        holderUserId: USER_ID,
        createdById: USER_ID,
        title: 'Открытая',
        comment: null,
        startsAt: new Date('2020-01-01T08:00:00.000Z'),
        endsAt: new Date('2020-01-01T09:00:00.000Z'),
        slotIndex: 0,
        status: 'confirmed',
        hideDetails: false,
        customFields: { [FIELD_ID]: ['ref-1'], k: 'ref-2' },
        decidedById: null,
        decidedAt: null,
        decisionReason: null,
        returnedAt: null,
        returnedById: null,
        createdAt: now,
        updatedAt: now,
        resource: {
          id: RES_2,
          name: 'Водитель',
          typeId: TYPE_2,
          color: 'red',
          ownerUserId: USER_ID,
          type: {
            id: TYPE_2,
            accessJson: DEFAULT_RESOURCE_TYPE_ACCESS,
            color: 'slate',
            formJson: {},
          },
        },
        series: null,
        linkedParentBooking: {
          id: 'b1',
          resourceId: RES_1,
          title: 'Секрет',
          hideDetails: true,
          holderUserId: OTHER_ID,
          createdById: OTHER_ID,
          resource: {
            name: 'Авто',
            ownerUserId: null,
            type: { accessJson: DEFAULT_RESOURCE_TYPE_ACCESS },
          },
        },
        linkedChildBookings: [],
      },
    ];
    users.findRefs.mockResolvedValue([{ id: USER_ID, displayName: 'Я', avatarUrl: null }]);
    access.canSeeDetails
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(false);
    access.canDecide.mockReturnValueOnce(true);
    cfRegistry.refsMany.mockResolvedValue([
      { id: 'ref-1', label: 'Ref 1' },
      { id: 'other', label: 'Other' },
    ]);

    const [first, second] = await presenter.presentMany(rows as never, makeUser());
    expect(first?.detailsHidden).toBe(true);
    expect(first?.title).toBeNull();
    expect(first?.customFields).toEqual({});
    expect(first?.holder.displayName).toBe('Сотрудник');
    expect(first?.permissions).toEqual({
      canEdit: false,
      canCancel: false,
      canDecide: true,
      canReturn: false,
    });
    expect(second?.linkedParentBooking).toMatchObject({
      id: 'b1',
      title: null,
      detailsHidden: true,
    });
    expect(second?.customFieldRefs).toEqual([{ id: 'ref-1', label: 'Ref 1' }]);

    access.canSeeDetails.mockReturnValueOnce(false);
    const one = await presenter.presentOne(rows[0] as never, makeUser());
    expect(one.id).toBe('b1');
  });

  it('buildConflictReport маскирует чужие скрытые брони и подбирает suggestedSlots', async () => {
    const start = new Date('2099-12-10T06:00:00.000Z');
    const end = new Date('2099-12-10T07:00:00.000Z');
    bookingsRepo.findOverlappingActive.mockResolvedValue([
      {
        id: 'b1',
        resourceId: RES_1,
        startsAt: start,
        endsAt: end,
        status: 'confirmed',
        holderUserId: OTHER_ID,
        createdById: OTHER_ID,
        title: 'Закрыто',
        hideDetails: true,
        resource: {
          name: 'Переговорная',
          ownerUserId: null,
          type: { accessJson: DEFAULT_RESOURCE_TYPE_ACCESS },
        },
      },
    ]);
    users.findRefs.mockResolvedValue([{ id: OTHER_ID, displayName: 'Коллега', avatarUrl: null }]);
    access.canSeeDetails.mockReturnValue(false);
    resourcesRepo.findAll.mockResolvedValue([
      { id: RES_1, name: 'Переговорная', status: 'available', quantity: 1 },
      { id: RES_2, name: 'Проектор', status: 'available', quantity: 1 },
    ]);
    bookingsRepo.findBusyInRange.mockResolvedValue([
      { resourceId: RES_1, startsAt: start, endsAt: end, slotIndex: 0 },
    ]);

    const report = await presenter.buildConflictReport({
      candidateResourceIds: [RES_1],
      linkedCandidateIds: [RES_2],
      startsAt: start,
      endsAt: end,
      actor: makeActor(),
    });
    expect(report.conflicts[0]).toMatchObject({
      title: null,
      detailsHidden: true,
      holderName: 'Коллега',
    });
    expect(report.suggestedSlots.length).toBeGreaterThan(0);

    const openEnded = await presenter.buildConflictReport({
      candidateResourceIds: [RES_1],
      startsAt: start,
      endsAt: null,
      actor: makeActor(),
    });
    expect(openEnded.suggestedSlots).toEqual([]);
  });
});
