import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_RESOURCE_TYPE_ACCESS,
  ErrorCode,
  RESOURCE_EVENTS,
  type AuthUser,
} from '@nodus/contracts';

import { resolveUpdateStatusAndLinkedAccess } from '../bookings/booking-batch-update.helper.js';
import { openMeetingSeriesChat } from './meeting-chat.helper.js';
import { finalizeMeetingBookingsTx } from './meeting-resources-detach.helper.js';

const U_ORG = '00000000-0000-4000-8000-000000000001';
const U_B = '00000000-0000-4000-8000-000000000002';
const U_DRV = '00000000-0000-4000-8000-000000000003';
const EV_ROOT = '00000000-0000-4000-8000-000000000101';
const EV_TAIL = '00000000-0000-4000-8000-000000000102';
const B1 = '00000000-0000-4000-8000-000000000201';
const B2 = '00000000-0000-4000-8000-000000000202';
const userB: AuthUser = { id: U_B, email: 'b@t', displayName: 'Б', permissions: [] };

/** Регрессии Волны 2: перепроверка claimSeriesConversation под локом, multi-pending в finalizeMeetingBookingsTx и approverTargetChanged при cancel linked. */
describe('Calendar Wave 10B review-round-2 regressions', () => {
  it('claimSeriesConversation перечитывает свежий seriesRootId и отклоняет исключённого участника', async () => {
    const occStart = new Date('2026-12-26T09:00:00.000Z');
    const tailBefore = {
      id: EV_TAIL,
      organizerId: U_ORG,
      title: 'Серия',
      startsAt: occStart,
      endsAt: new Date('2026-12-26T10:00:00.000Z'),
      allDay: false,
      timezone: 'Europe/Minsk',
      recurrenceJson: null,
      recurrenceUntil: null,
      seriesRootId: EV_ROOT,
      conversationId: null,
      isCompanyEvent: false,
      visibility: 'default',
      reminderMinutes: [],
      resourcesJson: [],
      cancelledAt: null,
      attendees: [
        { userId: U_ORG, rsvpStatus: 'accepted', rsvpComment: null },
        { userId: U_B, rsvpStatus: 'accepted', rsvpComment: null },
      ],
      exceptions: [],
    };
    const tailDetached = { ...tailBefore, seriesRootId: null };
    const attachSeriesConversation = vi.fn().mockResolvedValue(undefined);
    const lockEventsForUpdate = vi.fn().mockResolvedValue([]);
    const findById = vi
      .fn()
      .mockResolvedValueOnce(tailBefore)
      .mockResolvedValueOnce(tailDetached)
      .mockResolvedValueOnce(tailDetached);

    const runRetryable = vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
      try {
        return await fn({});
      } catch (err) {
        if ((err as { code?: string }).code === '40001') return fn({});
        throw err;
      }
    });

    await openMeetingSeriesChat(
      {
        repo: {
          findById,
          lockEventsForUpdate,
          findSeriesConversationId: vi.fn().mockResolvedValue(null),
          attachSeriesConversation,
        } as never,
        txRunner: { run: vi.fn(), runRetryable } as never,
        meetingChat: {
          openOrCreateMeetingGroup: vi.fn(async ({ claimSeriesConversation }) => {
            await claimSeriesConversation!('conv-new');
            return { id: 'conv-new' };
          }),
        } as never,
      },
      userB,
      EV_TAIL,
      { occurrenceStart: occStart.toISOString() },
    );

    expect(lockEventsForUpdate).toHaveBeenCalledTimes(2);
    expect(attachSeriesConversation).toHaveBeenCalledWith(EV_TAIL, null, 'conv-new', {});

    // Если за время создания группы пользователя исключили из мастер-события — привязка отклоняется 404.
    const removedEvent = {
      ...tailBefore,
      attendees: [{ userId: U_ORG, rsvpStatus: 'accepted', rsvpComment: null }],
    };
    await expect(
      openMeetingSeriesChat(
        {
          repo: {
            findById: vi.fn().mockResolvedValueOnce(tailBefore).mockResolvedValueOnce(removedEvent),
            lockEventsForUpdate: vi.fn().mockResolvedValue([]),
            findSeriesConversationId: vi.fn().mockResolvedValue(null),
            attachSeriesConversation: vi.fn(),
          } as never,
          txRunner: { run: vi.fn(), runRetryable } as never,
          meetingChat: {
            openOrCreateMeetingGroup: vi.fn(async ({ claimSeriesConversation }) => {
              await claimSeriesConversation!('conv-2');
              return { id: 'conv-2' };
            }),
          } as never,
        },
        userB,
        EV_TAIL,
        { occurrenceStart: occStart.toISOString() },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.CALENDAR_EVENT_NOT_FOUND });
  });

  it('finalizeMeetingBookingsTx собирает согласующих по всем pending-вхождениям серии и выставляет approvalRequested', async () => {
    const first = {
      id: B1,
      resourceId: 'r1',
      seriesId: null,
      eventId: EV_ROOT,
      holderUserId: U_ORG,
      createdById: U_ORG,
      status: 'confirmed',
      title: 'Встреча',
      startsAt: new Date('2026-12-26T09:00:00.000Z'),
      endsAt: new Date('2026-12-26T10:00:00.000Z'),
      hideDetails: false,
      resource: {
        name: 'Авто',
        typeId: 't1',
        ownerUserId: null,
        type: { requiresApproval: false, accessJson: DEFAULT_RESOURCE_TYPE_ACCESS },
      },
      linkedChildBookings: [],
    };
    const secondPending = {
      ...first,
      id: B2,
      status: 'pending',
      linkedChildBookings: [
        {
          id: 'c2',
          resourceId: 'drv-2',
          status: 'pending',
          resource: {
            name: 'Водитель 2',
            ownerUserId: U_DRV,
            type: { requiresApproval: true, accessJson: DEFAULT_RESOURCE_TYPE_ACCESS },
          },
        },
      ],
    };
    const emit = vi.fn().mockResolvedValue(undefined);
    await finalizeMeetingBookingsTx(
      {
        bookingsRepo: {
          findById: vi.fn().mockResolvedValue(first),
          findByIds: vi.fn().mockResolvedValue([secondPending]),
        } as never,
        access: {
          filterActiveUserIds: vi.fn().mockResolvedValue([U_DRV]),
          resolveApprovalManagerUserIds: vi.fn().mockResolvedValue([]),
          resolveManageAllUserIds: vi.fn().mockResolvedValue([]),
        } as never,
        events: { emit } as never,
      },
      {} as never,
      {
        actorId: U_ORG,
        parentRows: [],
        createdByResource: [
          {
            firstParentId: B1,
            pendingParentIds: [B2],
            count: 2,
            type: { requiresApproval: false, accessJson: DEFAULT_RESOURCE_TYPE_ACCESS },
            linkedType: { requiresApproval: true, accessJson: DEFAULT_RESOURCE_TYPE_ACCESS },
          },
        ],
      },
    );
    expect(emit).toHaveBeenCalledWith(
      expect.anything(),
      RESOURCE_EVENTS.BOOKING_CREATED,
      expect.objectContaining({
        approvalRequested: true,
        approvalManagerUserIds: [U_DRV],
      }),
      expect.anything(),
    );
  });

  it('resolveUpdateStatusAndLinkedAccess выставляет notifyApproval при снятии linked-контура с requiresApproval на pending-брони', () => {
    const activeChild = {
      id: 'c1',
      resourceId: 'drv-1',
      status: 'pending',
      resource: { ownerUserId: U_DRV, type: { requiresApproval: true, accessJson: {} } },
    };
    const res = resolveUpdateStatusAndLinkedAccess({
      item: {
        id: B1,
        resourceId: 'car-1',
        status: 'pending',
        holderUserId: U_B,
        startsAt: new Date('2026-12-26T09:00:00.000Z'),
        endsAt: new Date('2026-12-26T10:00:00.000Z'),
        resource: { ownerUserId: U_ORG },
        linkedChildBookings: [activeChild],
      } as never,
      activeChild: activeChild as never,
      itemRow: { id: 'car-1', owner_user_id: U_ORG } as never,
      resChanged: false,
      timeChanged: false,
      linkedAction: { kind: 'cancel', childId: 'c1' },
      linkedIntent: { mode: 'remove', linkedType: null, linkedViewer: null } as never,
      actor: { userId: U_B, roleIds: [], departmentId: null, canManageAll: false },
      targetType: { requiresApproval: true },
      targetViewer: { canBook: true, canManageResources: false } as never,
      lockedMap: new Map([['car-1', { id: 'car-1', owner_user_id: U_ORG } as never]]),
      access: {
        viewerFor: vi.fn().mockReturnValue({ canBook: true, canManageResources: false }),
        canDecide: vi.fn().mockReturnValue(false),
      } as never,
    });
    expect(res.nextStatus).toBe('pending');
    expect(res.notifyApproval).toBe(true);
  });
});
