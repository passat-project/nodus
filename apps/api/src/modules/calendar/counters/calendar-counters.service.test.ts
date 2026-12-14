import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { AuthUser, ResourceAccessActor } from '@nodus/contracts';

import {
  buildCalendarBuckets,
  findNextPendingInvitation,
  isApprovalRequestUrgent,
  isInvitationUrgent,
} from './calendar-counters.helpers.js';
import { CalendarCountersRepository } from './calendar-counters.repository.js';
import { CalendarCountersService } from './calendar-counters.service.js';

const USER_ID = randomUUID();
const ORG_ID = randomUUID();
const ROOM_ID = randomUUID();

const USER: AuthUser = {
  id: USER_ID,
  email: 'guest@nodus.local',
  displayName: 'Гость',
  permissions: [],
};

const ACTOR_REGULAR: ResourceAccessActor = {
  userId: USER_ID,
  departmentId: null,
  departmentIds: [],
  roleIds: [],
  canManageAll: false,
};

function makeEvent(overrides: Record<string, unknown> = {}) {
  const startsAt = new Date('2026-12-14T09:00:00.000Z');
  const endsAt = new Date('2026-12-14T10:00:00.000Z');
  return {
    id: randomUUID(),
    organizerId: ORG_ID,
    title: 'Совещание',
    description: null,
    startsAt,
    endsAt,
    allDay: false,
    timezone: 'Europe/Minsk',
    recurrenceJson: null,
    recurrenceUntil: null,
    seriesRootId: null,
    isCompanyEvent: false,
    visibility: 'default',
    reminderMinutes: [15],
    resourcesJson: [
      { resourceId: ROOM_ID, withLinked: false, linkedResourceId: null, customFields: {} },
    ],
    conversationId: null,
    cancelledAt: null,
    cancelledById: null,
    cancellationReason: null,
    createdAt: startsAt,
    updatedAt: startsAt,
    attendees: [
      {
        eventId: 'e',
        userId: ORG_ID,
        rsvpStatus: 'accepted',
        rsvpComment: null,
        respondedAt: null,
      },
      {
        eventId: 'e',
        userId: USER_ID,
        rsvpStatus: 'pending',
        rsvpComment: null,
        respondedAt: null,
      },
    ],
    exceptions: [],
    ...overrides,
  };
}

describe('CalendarCountersService, Repository и helpers (#1495)', () => {
  it('сворачивает серию в 1 ближайшее pending-вхождение, исключает прошедшие и события компании', () => {
    const friday = new Date('2026-12-11T10:00:00.000Z');
    const seriesEvent = makeEvent({
      startsAt: new Date('2026-12-11T07:00:00.000Z'),
      endsAt: new Date('2026-12-11T08:00:00.000Z'),
      recurrenceJson: { frequency: 'weekdays', interval: 1, count: 10 },
    });
    const next = findNextPendingInvitation(seriesEvent as never, USER_ID, friday);
    expect(next).not.toBeNull();
    expect(next!.occurrenceStart).toBe('2026-12-14T07:00:00.000Z');

    const companyEv = makeEvent({ isCompanyEvent: true });
    expect(findNextPendingInvitation(companyEv as never, USER_ID, friday)).toBeNull();

    const pastEv = makeEvent({
      startsAt: new Date('2026-12-10T07:00:00.000Z'),
      endsAt: new Date('2026-12-10T08:00:00.000Z'),
    });
    expect(findNextPendingInvitation(pastEv as never, USER_ID, friday)).toBeNull();
    expect(findNextPendingInvitation(seriesEvent as never, ORG_ID, friday)).toBeNull();
  });

  it('различает серый и красный уровни счётчика (понедельник в пятницу — красный; через 5 дней — серый)', async () => {
    const friday = new Date('2026-12-11T10:00:00.000Z');
    const mondayUrgent = makeEvent({
      title: 'Понедельничная планёрка',
      startsAt: new Date('2026-12-14T08:00:00.000Z'),
      endsAt: new Date('2026-12-14T09:00:00.000Z'),
    });
    const nextWeekNormal = makeEvent({
      title: 'Встреча через неделю',
      startsAt: new Date('2026-12-18T08:00:00.000Z'),
      endsAt: new Date('2026-12-18T09:00:00.000Z'),
    });

    const repo = {
      findCandidateInvitationSlices: vi.fn(async () => [mondayUrgent, nextWeekNormal]),
      findCandidateInvitationEvents: vi.fn(async () => [mondayUrgent, nextWeekNormal]),
      findApprovalTypes: vi.fn(async () => []),
      hasOwnedApprovalResource: vi.fn(async () => false),
      findResourceNames: vi.fn(async () => [{ id: ROOM_ID, name: 'Переговорная №1' }]),
      findPendingApprovalSlices: vi.fn(async () => []),
      findPendingApprovalFullRows: vi.fn(async () => []),
    };
    const access = {
      resolveActor: vi.fn(async () => ACTOR_REGULAR),
      viewerFor: vi.fn(() => ({ canBook: true, canManageResources: false })),
      canDecide: vi.fn(() => false),
    };
    const users = {
      findRefs: vi.fn(async () => [{ id: ORG_ID, displayName: 'Организатор', avatarUrl: null }]),
    };

    const service = new CalendarCountersService(
      repo as never,
      access as never,
      { presentMany: vi.fn(async () => []) } as never,
      users as never,
    );

    const counters = await service.getCounters(USER, friday);
    expect(counters.canReviewRequests).toBe(false);
    expect(repo.findPendingApprovalSlices).not.toHaveBeenCalled();
    expect(counters.invitations).toEqual({ urgent: 0, important: 1, normal: 1, quiet: 0 });
    expect(counters.requests).toEqual({ urgent: 0, important: 0, normal: 0, quiet: 0 });
    expect(counters.buckets).toEqual({ urgent: 0, important: 1, normal: 1, quiet: 0 });

    const list = await service.listInvitations(USER, friday);
    expect(list.items).toHaveLength(2);
    expect(list.items[0]).toMatchObject({
      title: 'Понедельничная планёрка',
      urgent: true,
      resourceNames: ['Переговорная №1'],
    });
    expect(list.items[1]).toMatchObject({
      title: 'Встреча через неделю',
      urgent: false,
    });

    expect(await service.listApprovalRequests(USER, friday)).toEqual({
      items: [],
      canReview: false,
    });
  });

  it('считает и отдаёт заявки на ресурсы для ответственного и покрывает методы CalendarCountersRepository', async () => {
    const now = new Date('2026-12-14T10:00:00.000Z');
    const bookingFresh = {
      id: randomUUID(),
      status: 'pending',
      linkedParentBookingId: null,
      startsAt: new Date('2026-12-20T10:00:00.000Z'),
      createdAt: new Date('2026-12-14T08:00:00.000Z'),
      resource: { ownerUserId: USER_ID, type: { accessJson: {}, requiresApproval: true } },
      linkedChildBookings: [],
    };
    const bookingStale = {
      id: randomUUID(),
      status: 'pending',
      linkedParentBookingId: null,
      startsAt: new Date('2026-12-22T10:00:00.000Z'),
      createdAt: new Date('2026-12-12T08:00:00.000Z'),
      resource: { ownerUserId: USER_ID, type: { accessJson: {}, requiresApproval: true } },
      linkedChildBookings: [],
    };
    const bookingForeign = {
      id: randomUUID(),
      status: 'pending',
      linkedParentBookingId: null,
      startsAt: new Date('2026-12-15T10:00:00.000Z'),
      createdAt: new Date('2026-12-14T08:00:00.000Z'),
      resource: { ownerUserId: ORG_ID, type: { accessJson: {}, requiresApproval: true } },
      linkedChildBookings: [],
    };

    const repo = {
      findCandidateInvitationSlices: vi.fn(async () => []),
      findCandidateInvitationEvents: vi.fn(async () => []),
      findApprovalTypes: vi.fn(async () => []),
      hasOwnedApprovalResource: vi.fn(async () => true),
      findResourceNames: vi.fn(async () => []),
      findPendingApprovalSlices: vi.fn(async () => [bookingFresh, bookingStale, bookingForeign]),
      findPendingApprovalFullRows: vi.fn(async () => [bookingFresh, bookingStale, bookingForeign]),
    };
    const access = {
      resolveActor: vi.fn(async () => ACTOR_REGULAR),
      viewerFor: vi.fn(() => ({ canBook: true, canManageResources: false })),
      canDecide: vi.fn(
        ({ resourceOwnerId }: { resourceOwnerId: string | null }) => resourceOwnerId === USER_ID,
      ),
    };
    const presenter = {
      presentMany: vi.fn(async (rows: Array<{ id: string }>) =>
        rows.map((r) => ({ id: r.id, status: 'pending' })),
      ),
    };

    const service = new CalendarCountersService(
      repo as never,
      access as never,
      presenter as never,
      { findRefs: vi.fn(async () => []) } as never,
    );

    const counters = await service.getCounters(USER, now);
    expect(counters.canReviewRequests).toBe(true);
    expect(counters.requests).toEqual({ urgent: 0, important: 1, normal: 1, quiet: 0 });

    const reqs = await service.listApprovalRequests(USER, now);
    expect(reqs.canReview).toBe(true);
    expect(reqs.items).toHaveLength(2);
    expect(reqs.items[0]!.urgent).toBe(false);
    expect(reqs.items[1]!.urgent).toBe(true);

    // Покрытие CalendarCountersRepository.
    const prismaMock = {
      resourceType: { findMany: vi.fn(async () => []) },
      resource: { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) },
      calendarEvent: { findMany: vi.fn(async () => []) },
      resourceBooking: { findMany: vi.fn(async () => []) },
    };
    const realRepo = new CalendarCountersRepository(prismaMock as never);
    const scopeRegular = {
      canReview: true,
      canManageAll: false,
      userId: USER_ID,
      manageableTypeIds: ['t-1'],
    };
    const scopeAdmin = {
      canReview: true,
      canManageAll: true,
      userId: USER_ID,
      manageableTypeIds: [],
    };
    expect(await realRepo.findApprovalTypes()).toEqual([]);
    expect(await realRepo.hasOwnedApprovalResource(USER_ID)).toBe(false);
    expect(await realRepo.findResourceNames([])).toEqual([]);
    expect(await realRepo.findResourceNames([ROOM_ID])).toEqual([]);
    expect(await realRepo.findCandidateInvitationSlices(USER_ID, now)).toEqual([]);
    expect(await realRepo.findCandidateInvitationEvents(USER_ID, now)).toEqual([]);
    expect(await realRepo.findPendingApprovalSlices(now, scopeRegular)).toEqual([]);
    expect(await realRepo.findPendingApprovalFullRows(now, scopeAdmin)).toEqual([]);

    expect(buildCalendarBuckets(0, 0)).toEqual({ urgent: 0, important: 0, normal: 0, quiet: 0 });
    expect(
      isInvitationUrgent('2026-12-14T10:00:00.000Z', new Date('2026-12-15T20:59:59.999Z')),
    ).toBe(true);
    expect(
      isApprovalRequestUrgent(
        {
          startsAt: new Date('2026-12-25T10:00:00.000Z'),
          createdAt: new Date('2026-12-13T09:00:00.000Z'),
        },
        new Date('2026-12-15T20:59:59.999Z'),
        new Date('2026-12-13T10:00:00.000Z'),
      ),
    ).toBe(true);
  });
});
