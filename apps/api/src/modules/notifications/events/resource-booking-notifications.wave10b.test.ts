import { describe, expect, it, vi } from 'vitest';
import { RESOURCE_EVENTS } from '@nodus/contracts';

import { ResourceBookingNotificationsHandler } from './resource-booking-notifications.handler.js';

const U_HOLDER = '00000000-0000-4000-8000-000000000001';
const U_OWNER = '00000000-0000-4000-8000-000000000002';
const U_DRIVER = '00000000-0000-4000-8000-000000000003';
const U_ADMIN = '00000000-0000-4000-8000-000000000004';
const B_1 = '00000000-0000-4000-8000-000000000201';
const RES_1 = '00000000-0000-4000-8000-000000000101';
const TYPE_1 = '00000000-0000-4000-8000-000000000011';

describe('ResourceBookingNotificationsHandler Wave 10B regressions', () => {
  it('уведомляет снятого водителя и согласующих по approvalRequested даже если первое вхождение серии confirmed', async () => {
    const createFromEvent = vi.fn().mockResolvedValue([]);
    const handler = new ResourceBookingNotificationsHandler(
      {
        createFromEvent,
        countUnread: vi.fn().mockResolvedValue(1),
        findUnreadBuckets: vi.fn().mockResolvedValue({}),
      } as never,
      { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) } as never,
      { emit: vi.fn().mockResolvedValue(undefined) } as never,
      { isEnabled: vi.fn().mockResolvedValue(true) } as never,
      {} as never,
      { holdersOf: vi.fn().mockResolvedValue([{ id: U_ADMIN }]) } as never,
      { setContext: vi.fn(), warn: vi.fn() } as never,
    );

    await handler.handle({
      id: 'ev-1',
      type: RESOURCE_EVENTS.BOOKING_UPDATED,
      aggregateType: 'resource_booking',
      aggregateId: B_1,
      actorId: U_HOLDER,
      createdAt: '2026-12-25T10:00:00.000Z',
      payload: {
        bookingId: B_1,
        resourceId: RES_1,
        resourceName: 'Авто 1',
        typeId: TYPE_1,
        holderUserId: U_HOLDER,
        createdById: U_HOLDER,
        resourceOwnerId: U_OWNER,
        linkedResourceOwnerId: null,
        removedLinkedResourceOwnerIds: [U_DRIVER],
        approvalRequested: true,
        approvalManagerUserIds: [],
        startsAt: '2026-12-26T09:00:00.000Z',
        endsAt: '2026-12-26T11:00:00.000Z',
        status: 'confirmed',
        hideDetails: false,
      },
    });

    const rows = createFromEvent.mock.calls[0]![0] as Array<{ user_id: string; kind: string }>;
    expect(rows.map((r) => ({ userId: r.user_id, kind: r.kind }))).toEqual(
      expect.arrayContaining([
        { userId: U_ADMIN, kind: 'resource.booking_approval_requested' },
        { userId: U_DRIVER, kind: 'resource.booking_assigned_owner' },
      ]),
    );
  });
});
