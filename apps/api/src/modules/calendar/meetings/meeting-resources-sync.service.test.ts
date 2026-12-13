import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, type AuthUser, type ResourceAccessActor } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import type { LockedResourceRow } from '../resources/resources.repository.js';
import { MeetingResourcesSyncService } from './meeting-resources-sync.service.js';

const USER_ID = '00000000-0000-4000-8000-000000000001';
const EVENT_ID = '00000000-0000-4000-8000-000000000101';
const TYPE_ROOM = '00000000-0000-4000-8000-000000000201';
const TYPE_CAR = '00000000-0000-4000-8000-000000000202';
const TYPE_DRIVER = '00000000-0000-4000-8000-000000000203';
const RES_ROOM = '00000000-0000-4000-8000-000000000301';
const RES_CAR = '00000000-0000-4000-8000-000000000302';
const RES_DRIVER = '00000000-0000-4000-8000-000000000303';
const BOOKING_ID = '00000000-0000-4000-8000-000000000401';

/** Фабрики тестовых сущностей для проверки синхронизации ресурсов встречи. */
const makeUser = (): AuthUser => ({
  id: USER_ID,
  email: 'u@nodus.test',
  displayName: 'Иванов',
  permissions: [],
});
const makeActor = (): ResourceAccessActor => ({
  userId: USER_ID,
  departmentId: null,
  roleIds: [],
  canManageAll: false,
});
const makeLocked = (id: string, type_id: string, name: string): LockedResourceRow => ({
  id,
  type_id,
  name,
  quantity: 1,
  status: 'available',
  owner_user_id: null,
});

/** Собирает `MeetingResourcesSyncService` с типовыми моками репозиториев. */
function makeService() {
  const bookingsRepo = {
    findBusyInRange: vi.fn().mockResolvedValue([]),
    createManyBookings: vi.fn().mockResolvedValue(undefined),
    findById: vi.fn().mockResolvedValue({
      id: BOOKING_ID,
      resourceId: RES_ROOM,
      holderUserId: USER_ID,
      createdById: USER_ID,
      title: 'Планёрка',
      startsAt: new Date('2030-05-01T07:00:00.000Z'),
      endsAt: new Date('2030-05-01T08:00:00.000Z'),
      status: 'confirmed',
      hideDetails: false,
      resource: { id: RES_ROOM, name: 'Переговорная 1', typeId: TYPE_ROOM, ownerUserId: null },
      linkedChildBookings: [],
    }),
  };
  const resourcesRepo = { cancelBookingsWithChildren: vi.fn().mockResolvedValue(undefined) };
  const availability = { resolveCandidates: vi.fn() };
  const access = {
    viewerFor: vi
      .fn()
      .mockReturnValue({ canView: true, canBook: true, canManage: false, autoApprove: true }),
    isResourceManager: vi.fn().mockReturnValue(false),
    resolveManagerUserIds: vi.fn().mockResolvedValue([]),
  };
  const meetingsRepo = {
    findBookingsByEventIds: vi.fn().mockResolvedValue([]),
    lockEventForUpdate: vi.fn().mockResolvedValue({ id: EVENT_ID }),
    lockEventsForUpdate: vi.fn().mockResolvedValue([{ id: EVENT_ID }]),
    findById: vi.fn().mockResolvedValue(null),
    upsertException: vi.fn().mockResolvedValue({}),
  };
  const events = { emit: vi.fn().mockResolvedValue(undefined) };
  const cfRegistry = { prepareCreate: vi.fn().mockResolvedValue({}) };
  const reminders = {
    cancelForBookingsTx: vi.fn().mockResolvedValue(undefined),
    syncBookingReturnReminderTx: vi.fn().mockResolvedValue(undefined),
    syncBookingReturnRemindersBatchTx: vi.fn().mockResolvedValue(undefined),
  };
  const service = new MeetingResourcesSyncService(
    bookingsRepo as never,
    resourcesRepo as never,
    availability as never,
    access as never,
    meetingsRepo as never,
    events as never,
    cfRegistry as never,
    reminders as never,
  );
  return {
    service,
    bookingsRepo,
    resourcesRepo,
    availability,
    access,
    meetingsRepo,
    events,
    reminders,
  };
}

describe('MeetingResourcesSyncService', () => {
  it('собирает resourceId существующих броней + кандидатов и освобождает выбранные вхождения', async () => {
    const ctx = makeService();
    ctx.meetingsRepo.findBookingsByEventIds.mockResolvedValue([
      {
        id: BOOKING_ID,
        resourceId: RES_ROOM,
        status: 'confirmed',
        eventOccurrenceStart: new Date('2030-05-01T07:00:00.000Z'),
        startsAt: new Date('2030-05-01T07:00:00.000Z'),
        linkedChildBookings: [{ resourceId: RES_DRIVER }],
      },
    ]);
    ctx.availability.resolveCandidates.mockResolvedValue({
      primaryIds: [RES_CAR],
      linkedIds: [RES_DRIVER],
    });

    const ids = await ctx.service.collectLockResourceIds({} as never, EVENT_ID, [
      { resourceId: RES_CAR, withLinked: true, linkedResourceId: RES_DRIVER, customFields: {} },
    ]);
    expect(new Set(ids)).toEqual(new Set([RES_ROOM, RES_CAR, RES_DRIVER]));

    await ctx.service.releaseForEventTx(
      {} as never,
      EVENT_ID,
      (iso) => iso === '2030-05-01T07:00:00.000Z',
    );
    expect(ctx.resourcesRepo.cancelBookingsWithChildren).toHaveBeenCalledWith(
      [BOOKING_ID],
      expect.anything(),
    );
    expect(ctx.reminders.cancelForBookingsTx).toHaveBeenCalledWith(expect.anything(), [BOOKING_ID]);
  });

  it('бронирует основной + связанный ресурс (авто + водитель), маскирует private и планирует возврат', async () => {
    const ctx = makeService();
    ctx.availability.resolveCandidates.mockResolvedValue({
      type: {
        id: TYPE_CAR,
        accessJson: {},
        formJson: null,
        requiresApproval: false,
        linkedResourceTypeId: TYPE_DRIVER,
        linkedResourceOptional: true,
      },
      linkedType: { id: TYPE_DRIVER, accessJson: {}, requiresApproval: false },
      primaryIds: [RES_CAR],
      linkedIds: [RES_DRIVER],
    });
    const lockedMap = new Map<string, LockedResourceRow>([
      [RES_CAR, makeLocked(RES_CAR, TYPE_CAR, 'Авто 1')],
      [RES_DRIVER, makeLocked(RES_DRIVER, TYPE_DRIVER, 'Водитель 1')],
    ]);

    const res = await ctx.service.reserveForOccurrencesTx({} as never, {
      user: makeUser(),
      actor: makeActor(),
      eventId: EVENT_ID,
      organizerId: USER_ID,
      title: 'Секретный выезд',
      visibility: 'private',
      repeating: false,
      occurrences: [
        {
          occurrenceStart: '2030-05-01T07:00:00.000Z',
          period: { startsAt: '2030-05-01T07:00:00.000Z', endsAt: '2030-05-02T07:00:00.000Z' },
        },
      ],
      resources: [
        { resourceId: RES_CAR, withLinked: true, linkedResourceId: null, customFields: {} },
      ],
      conflictPolicy: 'fail',
      lockedMap,
    });

    expect(res.skippedByOccurrence.size).toBe(0);
    expect(ctx.bookingsRepo.createManyBookings).toHaveBeenCalledTimes(2);
    expect(ctx.bookingsRepo.createManyBookings.mock.calls[0]![0][0].hideDetails).toBe(true);
    expect(ctx.reminders.syncBookingReturnRemindersBatchTx).toHaveBeenCalledTimes(1);
    expect(ctx.events.emit).toHaveBeenCalledTimes(1);
  });

  it('при конфликте серии с conflictPolicy=skip пропускает занятое вхождение, а при fail бросает 409', async () => {
    const ctx = makeService();
    ctx.availability.resolveCandidates.mockResolvedValue({
      type: {
        id: TYPE_ROOM,
        accessJson: {},
        formJson: null,
        requiresApproval: false,
        linkedResourceTypeId: null,
        linkedResourceOptional: true,
      },
      linkedType: null,
      primaryIds: [RES_ROOM],
      linkedIds: [],
    });
    ctx.bookingsRepo.findBusyInRange.mockResolvedValue([
      {
        resourceId: RES_ROOM,
        startsAt: new Date('2030-05-01T07:00:00.000Z'),
        endsAt: new Date('2030-05-01T08:00:00.000Z'),
        slotIndex: 0,
      },
    ]);
    const baseInput = {
      user: makeUser(),
      actor: makeActor(),
      eventId: EVENT_ID,
      organizerId: USER_ID,
      title: 'Серия',
      visibility: 'default' as const,
      repeating: true,
      occurrences: [
        {
          occurrenceStart: '2030-05-01T07:00:00.000Z',
          period: { startsAt: '2030-05-01T07:00:00.000Z', endsAt: '2030-05-01T08:00:00.000Z' },
        },
        {
          occurrenceStart: '2030-05-02T07:00:00.000Z',
          period: { startsAt: '2030-05-02T07:00:00.000Z', endsAt: '2030-05-02T08:00:00.000Z' },
        },
      ],
      resources: [
        { resourceId: RES_ROOM, withLinked: false, linkedResourceId: null, customFields: {} },
      ],
      lockedMap: new Map([[RES_ROOM, makeLocked(RES_ROOM, TYPE_ROOM, 'Зал 1')]]),
    };

    const skipped = await ctx.service.reserveForOccurrencesTx({} as never, {
      ...baseInput,
      conflictPolicy: 'skip',
    });
    expect(skipped.skippedByOccurrence.get('2030-05-01T07:00:00.000Z')).toEqual([RES_ROOM]);

    await expect(
      ctx.service.reserveForOccurrencesTx({} as never, { ...baseInput, conflictPolicy: 'fail' }),
    ).rejects.toMatchObject({ code: ErrorCode.RESOURCE_BOOKING_CONFLICT });
  });

  it('отклоняет бронирование при отсутствии прав canBook и фиксирует обратное отцепление ресурса', async () => {
    const ctx = makeService();
    ctx.access.viewerFor.mockReturnValue({
      canView: true,
      canBook: false,
      canManage: false,
      autoApprove: false,
    });
    ctx.availability.resolveCandidates.mockResolvedValue({
      type: {
        id: TYPE_ROOM,
        accessJson: {},
        formJson: null,
        requiresApproval: false,
        linkedResourceTypeId: null,
        linkedResourceOptional: true,
      },
      linkedType: null,
      primaryIds: [RES_ROOM],
      linkedIds: [],
    });

    await expect(
      ctx.service.reserveForOccurrencesTx({} as never, {
        user: makeUser(),
        actor: makeActor(),
        eventId: EVENT_ID,
        organizerId: USER_ID,
        title: 'Нет прав',
        visibility: 'default',
        repeating: false,
        occurrences: [
          {
            occurrenceStart: '2030-05-01T07:00:00.000Z',
            period: { startsAt: '2030-05-01T07:00:00.000Z', endsAt: '2030-05-01T08:00:00.000Z' },
          },
        ],
        resources: [
          { resourceId: RES_ROOM, withLinked: false, linkedResourceId: null, customFields: {} },
        ],
        conflictPolicy: 'fail',
        lockedMap: new Map(),
      }),
    ).rejects.toBeInstanceOf(DomainException);

    ctx.meetingsRepo.findById.mockResolvedValue({
      id: EVENT_ID,
      organizerId: USER_ID,
      title: 'Планёрка',
      visibility: 'default',
      cancelledAt: null,
      attendees: [{ userId: USER_ID }],
      exceptions: [],
    });
    await ctx.service.handleBookingsDetachedTx(
      {} as never,
      [
        {
          id: BOOKING_ID,
          eventId: EVENT_ID,
          resourceId: RES_ROOM,
          eventOccurrenceStart: new Date('2030-05-01T07:00:00.000Z'),
          startsAt: new Date('2030-05-01T07:00:00.000Z'),
          resource: { name: 'Переговорная 1' },
        } as never,
      ],
      'admin-1',
      'Ремонт',
    );
    expect(ctx.meetingsRepo.upsertException).toHaveBeenCalledTimes(1);
    expect(ctx.events.emit).toHaveBeenCalledTimes(2);
  });
});
