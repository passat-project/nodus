import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_RESOURCE_TYPE_ACCESS,
  type AuthUser,
  type ResourceAccessActor,
} from '@nodus/contracts';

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

describe('BookingPresenterService', () => {
  const access = {
    resolveActor: vi.fn(),
    viewerFor: vi.fn(),
    canSeeDetails: vi.fn(),
    canSeeRowDetails: vi.fn(),
    canManageBooking: vi.fn(),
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
        decisionReason: 'Скрытая причина',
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
            requiresApproval: true,
          },
        },
        series: { id: 's1', recurrenceJson: { freq: 'daily', interval: 1 } },
        linkedParentBooking: null,
        linkedChildBookings: [
          {
            id: 'b-child',
            resourceId: RES_2,
            status: 'pending',
            resource: {
              name: 'Водитель',
              ownerUserId: USER_ID,
              type: { accessJson: DEFAULT_RESOURCE_TYPE_ACCESS, requiresApproval: false },
            },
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
    access.canSeeRowDetails.mockReturnValueOnce(false).mockReturnValueOnce(true);
    access.canManageBooking.mockReturnValueOnce(false).mockReturnValueOnce(true);
    access.canSeeDetails.mockReturnValueOnce(false);
    access.canDecide.mockReturnValueOnce(true);
    cfRegistry.refsMany.mockResolvedValue([
      { id: 'ref-1', label: 'Ref 1' },
      { id: 'other', label: 'Other' },
    ]);

    const [first, second] = await presenter.presentMany(rows as never, makeUser());
    expect(first?.detailsHidden).toBe(true);
    expect(first?.title).toBeNull();
    expect(first?.decisionReason).toBeNull();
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

    access.canSeeRowDetails.mockReturnValueOnce(false);
    access.canManageBooking.mockReturnValueOnce(false);
    const one = await presenter.presentOne(rows[0] as never, makeUser());
    expect(one.id).toBe('b1');

    // Проверка canReturn: true только для бессрочной (`endsAt === null`) начавшейся confirmed-брони, false для срочной.
    const startedAt = new Date(Date.now() - 3_600_000);
    const urgentConfirmed = {
      ...rows[0]!,
      id: 'b-urgent',
      status: 'confirmed',
      startsAt: startedAt,
      endsAt: new Date(Date.now() + 3_600_000),
      hideDetails: false,
      linkedParentBookingId: null,
      linkedParentBooking: null,
    };
    const openEndedConfirmed = { ...urgentConfirmed, id: 'b-open', endsAt: null };
    access.canSeeRowDetails.mockReturnValue(true);
    access.canManageBooking.mockReturnValue(true);
    const [urgentDto, openEndedDto] = await presenter.presentMany(
      [urgentConfirmed, openEndedConfirmed] as never,
      makeUser(),
    );
    expect(urgentDto?.permissions.canReturn).toBe(false);
    expect(openEndedDto?.permissions.canReturn).toBe(true);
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
    access.canSeeRowDetails.mockReturnValue(false);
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
