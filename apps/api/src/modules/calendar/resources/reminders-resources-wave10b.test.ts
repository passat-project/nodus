import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, RESOURCE_EVENTS, type AuthUser } from '@nodus/contracts';

import { validateMeetingReminderRow } from '../reminders/calendar-reminders.builder.js';
import { CalendarRemindersQueue } from '../reminders/calendar-reminders.queue.js';
import { CalendarRemindersService } from '../reminders/calendar-reminders.service.js';
import { ResourceTypesService } from '../resource-types/resource-types.service.js';
import { cancelAndEmitResourceArchiveBookings } from './resources-archive.helper.js';
import { ResourcesService } from './resources.service.js';

const U_ORG = '00000000-0000-4000-8000-000000000001';
const U_A = '00000000-0000-4000-8000-000000000002';
const U_B = '00000000-0000-4000-8000-000000000003';
const EV_ID = '00000000-0000-4000-8000-000000000101';
const RES_A = '00000000-0000-4000-8000-000000000201';
const RES_DRV = '00000000-0000-4000-8000-000000000203';
const TYPE_A = '00000000-0000-4000-8000-000000000301';
const orgUser: AuthUser = { id: U_ORG, email: 'org@t', displayName: 'Орг', permissions: [] };

describe('Reminders & Resources Wave 10B regressions', () => {
  it('validateMeetingReminderRow и sweepOnce отменяют просроченные напоминания без отправки', async () => {
    const pastStart = new Date('2026-12-20T09:00:00.000Z');
    const pastEnd = new Date('2026-12-20T10:00:00.000Z');
    const now = new Date('2026-12-25T10:00:00.000Z');
    expect(
      validateMeetingReminderRow(
        {
          id: 'r1',
          kind: 'meeting_reminder',
          entity_id: EV_ID,
          occurrence_start: pastStart,
          user_id: U_ORG,
          due_at: new Date('2026-12-20T08:45:00.000Z'),
          idempotency_key: 'k1',
        },
        {
          id: EV_ID,
          organizerId: U_ORG,
          title: 'Прошлая',
          visibility: 'default',
          startsAt: pastStart,
          endsAt: pastEnd,
          recurrenceUntil: null,
          reminderMinutes: [15],
          isCompanyEvent: false,
          cancelledAt: null,
          attendees: [],
          exceptions: [],
        } as never,
        now,
      ),
    ).toBeNull();

    const markStatus = vi.fn().mockResolvedValue(undefined);
    const emit = vi.fn();
    const svc = new CalendarRemindersService(
      {
        lockDuePending: vi.fn().mockResolvedValue([
          {
            id: 'rem-booking',
            kind: 'booking_return_due',
            entity_id: 'b1',
            occurrence_start: pastEnd,
            user_id: U_ORG,
            due_at: new Date('2026-12-19T10:00:00.000Z'),
          },
        ]),
        findEventsWithDetails: vi.fn().mockResolvedValue([]),
        findBookingsByIds: vi.fn().mockResolvedValue([
          {
            id: 'b1',
            resourceId: RES_A,
            status: 'confirmed',
            holderUserId: U_ORG,
            endsAt: pastEnd,
            resource: { name: 'Авто' },
          },
        ]),
        markStatus,
      } as never,
      { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) } as never,
      { emit } as never,
      { isEnabled: vi.fn().mockResolvedValue(true) } as never,
      { filterActiveUserIds: vi.fn().mockResolvedValue([U_ORG]) } as never,
    );
    expect(await svc.sweepOnce(now)).toEqual({ sent: 0, cancelled: 1 });
    expect(emit).not.toHaveBeenCalled();
    expect(markStatus).toHaveBeenCalledWith(['rem-booking'], 'cancelled', null, expect.anything());
  });

  it('CalendarRemindersQueue повторяет регистрацию scheduler-ов после сбоя и переживает destroy', async () => {
    const logger = { setContext: vi.fn(), warn: vi.fn() };
    const queue = new CalendarRemindersQueue(logger as never);
    const upsertJobScheduler = vi
      .fn()
      .mockRejectedValueOnce(new Error('redis down'))
      .mockResolvedValue(undefined);
    const add = vi.fn().mockResolvedValue(undefined);
    (queue as unknown as { queue: unknown }).queue = { upsertJobScheduler, add, close: vi.fn() };

    await queue.ensureSchedulersRegistered();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    await queue.ensureSchedulersRegistered();
    expect(upsertJobScheduler).toHaveBeenCalledTimes(3);
    expect(add).toHaveBeenCalledTimes(1);
    await queue.onModuleDestroy();
  });

  it('ResourcesService и ResourceTypesService запрещают PATCH архивных и архивацию типа со ссылками', async () => {
    const txRunner = {
      run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})),
      runRetryable: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})),
    };
    const resSvc = new ResourcesService(
      {
        findById: vi.fn().mockResolvedValue({
          id: RES_A,
          typeId: TYPE_A,
          status: 'archived',
          archivedAt: new Date(),
        }),
        lockByIdsForUpdate: vi.fn().mockResolvedValue([{ id: RES_A }]),
      } as never,
      {
        lockByIdsForShare: vi.fn(),
        findById: vi.fn().mockResolvedValue({ id: TYPE_A, archivedAt: null, accessJson: {} }),
      } as never,
      {
        resolveActor: vi.fn().mockResolvedValue({ userId: U_ORG, canManageAll: true }),
        viewerFor: vi
          .fn()
          .mockReturnValueOnce({ canBook: false, canManageResources: false })
          .mockReturnValue({ canBook: true, canManageResources: true }),
      } as never,
      txRunner as never,
      { emit: vi.fn() } as never,
      { findRefs: vi.fn() } as never,
    );
    // Права проверяются ДО 409 CONFLICT архива (403 для постороннего).
    await expect(resSvc.update(orgUser, RES_A, { status: 'available' })).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });
    await expect(resSvc.update(orgUser, RES_A, { status: 'available' })).rejects.toMatchObject({
      code: ErrorCode.CONFLICT,
    });

    const typeSvc = new ResourceTypesService(
      {
        lockGraphAdvisory: vi.fn(),
        lockByIdsForUpdate: vi.fn(),
        findById: vi
          .fn()
          .mockResolvedValueOnce({ id: TYPE_A, code: null, archivedAt: new Date() })
          .mockResolvedValueOnce({ id: TYPE_A, code: null, archivedAt: null })
          .mockResolvedValueOnce({
            id: TYPE_A,
            code: null,
            archivedAt: new Date(),
            linkedResourceTypeId: '00000000-0000-4000-8000-000000000302',
          })
          .mockResolvedValueOnce({
            id: '00000000-0000-4000-8000-000000000302',
            code: null,
            archivedAt: new Date(),
            linkedResourceTypeId: null,
          }),
        hasActiveResources: vi.fn().mockResolvedValue(false),
        hasActiveReferencingTypes: vi.fn().mockResolvedValue(true),
      } as never,
      { resolveActor: vi.fn().mockResolvedValue({ userId: U_ORG, canManageAll: true }) } as never,
      txRunner as never,
      { emit: vi.fn() } as never,
      { lockRegistry: vi.fn() } as never,
    );
    await expect(typeSvc.update(orgUser, TYPE_A, { name: 'X' })).rejects.toMatchObject({
      code: ErrorCode.CONFLICT,
    });
    await expect(typeSvc.archive(orgUser, TYPE_A)).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_TYPE_IN_USE,
    });
    await expect(typeSvc.restore(orgUser, TYPE_A)).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });
  });

  it('cancelAndEmitResourceArchiveBookings автоподтверждает optional pending и синхронизирует встречу', async () => {
    const confirmPendingBookingsByIds = vi.fn().mockResolvedValue(undefined);
    const lockBookingsForUpdate = vi.fn().mockResolvedValue(undefined);
    const handleLinkedResourceDetachedTx = vi.fn().mockResolvedValue(undefined);
    const emit = vi.fn().mockResolvedValue(undefined);
    await cancelAndEmitResourceArchiveBookings({
      repo: {
        lockBookingsForUpdate,
        cancelBookingsWithChildren: vi.fn().mockResolvedValue(1),
        confirmPendingBookingsByIds,
      } as never,
      events: { emit } as never,
      tx: {} as never,
      existing: { id: RES_DRV, name: 'Водитель 1', typeId: TYPE_A, ownerUserId: U_B } as never,
      activeFuture: [
        {
          id: 'child-1',
          seriesId: null,
          eventId: EV_ID,
          eventOccurrenceStart: new Date('2026-12-26T09:00:00.000Z'),
          startsAt: new Date('2026-12-26T09:00:00.000Z'),
          endsAt: new Date('2026-12-26T10:00:00.000Z'),
          status: 'pending',
          holderUserId: U_ORG,
          createdById: U_ORG,
          title: 'Поездка',
          hideDetails: false,
          linkedParentBookingId: 'parent-1',
          linkedChildBookings: [],
          linkedParentBooking: {
            id: 'parent-1',
            resourceId: RES_A,
            seriesId: null,
            eventId: EV_ID,
            eventOccurrenceStart: new Date('2026-12-26T09:00:00.000Z'),
            holderUserId: U_ORG,
            createdById: U_ORG,
            title: 'Поездка',
            startsAt: new Date('2026-12-26T09:00:00.000Z'),
            endsAt: new Date('2026-12-26T10:00:00.000Z'),
            status: 'pending',
            hideDetails: false,
            resource: {
              name: 'Авто 1',
              typeId: TYPE_A,
              ownerUserId: U_A,
              type: { linkedResourceOptional: true, requiresApproval: false },
            },
          },
        },
      ] as never,
      actorId: U_ORG,
      meetingResourcesSync: {
        lockMeetingEventsForBookingsTx: vi.fn().mockResolvedValue(undefined),
        handleBookingsDetachedTx: vi.fn().mockResolvedValue(undefined),
        handleLinkedResourceDetachedTx,
      } as never,
    });
    expect(lockBookingsForUpdate).toHaveBeenCalled();
    expect(confirmPendingBookingsByIds).toHaveBeenCalledWith(['parent-1'], expect.anything());
    expect(handleLinkedResourceDetachedTx).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith(
      expect.anything(),
      RESOURCE_EVENTS.BOOKING_UPDATED,
      expect.objectContaining({ bookingId: 'parent-1', status: 'confirmed' }),
      expect.anything(),
    );
  });
});
