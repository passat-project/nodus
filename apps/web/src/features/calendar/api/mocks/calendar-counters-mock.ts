import {
  addUnreadBuckets,
  COUNTER_THRESHOLDS,
  EMPTY_UNREAD_BUCKETS,
  staleThresholdCutoff,
  workdayDeadlineCutoff,
  type CalendarCounters,
  type CalendarInvitationItem,
  type CalendarInvitationsResponse,
  type ResourceApprovalRequestsResponse,
  type UnreadBuckets,
} from '@nodus/contracts';

import type { MeetingsMockStore } from './meetings-mock-store.js';
import type { MockActor, ResourcesMockStore } from './resources-mock-store.js';

function makeBuckets(urgent: number, total: number): UnreadBuckets {
  if (total <= 0) return { ...EMPTY_UNREAD_BUCKETS };
  const important = Math.min(Math.max(0, urgent), total);
  return { urgent: 0, important, normal: Math.max(0, total - important), quiet: 0 };
}

/** Паритетный MSW-мок списка будущих неотвеченных приглашений пользователя (`GET /calendar/invitations`). */
export function mockCalendarInvitations(
  meetings: MeetingsMockStore,
  actor: MockActor,
  now = new Date(),
): CalendarInvitationsResponse {
  const soonEnd = workdayDeadlineCutoff(now, COUNTER_THRESHOLDS.CALENDAR_INVITE_SOON_HOURS).endUtc;
  const nowMs = now.getTime();
  const from = new Date(nowMs - 24 * 3_600_000).toISOString();
  const to = new Date(nowMs + 366 * 86_400_000).toISOString();
  const allResources = new Map(
    meetings.resources.listResources(actor, { includeArchived: true }).map((r) => [r.id, r.name]),
  );

  const byEvent = new Map<string, CalendarInvitationItem>();
  for (const occ of meetings.window({ from, to })) {
    if (byEvent.has(occ.series.id)) continue;
    if (occ.body.isCompanyEvent || occ.series.organizer.id === actor.id) continue;
    if (Date.parse(occ.body.endsAt) <= nowMs) continue;
    const my = occ.attendees.find((a) => a.user.id === actor.id);
    if (!my || my.status !== 'pending') continue;
    const organizer = occ.series.organizer;
    const resourceNames = [
      ...new Set(
        occ.body.resources
          .map((r) => allResources.get(r.resourceId))
          .filter((name): name is string => Boolean(name)),
      ),
    ];
    byEvent.set(occ.series.id, {
      eventId: occ.series.id,
      occurrenceStart: occ.occurrenceStart,
      title: occ.body.title,
      startsAt: occ.body.startsAt,
      endsAt: occ.body.endsAt,
      allDay: occ.body.allDay,
      visibility: occ.body.visibility,
      repeating: Boolean(occ.body.recurrence),
      recurrence: occ.body.recurrence,
      organizer,
      attendeesCount: Math.max(1, occ.attendees.length),
      resourceNames,
      urgent: Date.parse(occ.body.startsAt) <= soonEnd.getTime(),
    });
  }

  return {
    items: [...byEvent.values()].sort(
      (a, b) =>
        Date.parse(a.startsAt) - Date.parse(b.startsAt) || a.eventId.localeCompare(b.eventId),
    ),
  };
}

/** Паритетный MSW-мок очереди заявок на ресурсы (`GET /resources/approval-requests`). */
export function mockResourceApprovalRequests(
  resources: ResourcesMockStore,
  actor: MockActor,
  now = new Date(),
): ResourceApprovalRequestsResponse {
  const types = resources.listTypes(actor, false);
  const approvalTypeIds = new Set(types.filter((t) => t.requiresApproval).map((t) => t.id));
  const resList = resources.listResources(actor, { includeArchived: false });
  const canReview =
    actor.canManageAll ||
    types.some((t) => t.requiresApproval && t.viewer.canManageResources) ||
    resList.some((r) => approvalTypeIds.has(r.typeId) && r.ownerUserId === actor.id);
  if (!canReview) return { items: [], canReview: false };

  const soonEnd = workdayDeadlineCutoff(now, COUNTER_THRESHOLDS.RESOURCE_BOOKING_SOON_HOURS).endUtc;
  const staleCutoff = staleThresholdCutoff(now, COUNTER_THRESHOLDS.RESOURCE_BOOKING_STALE_HOURS);
  const nowMs = now.getTime();
  const from = new Date(nowMs - 365 * 86_400_000).toISOString();
  const to = new Date(nowMs + 365 * 86_400_000).toISOString();

  const items = resources
    .listBookings(actor, from, to, false)
    .filter(
      (b) =>
        b.linkedParentBookingId === null &&
        b.status === 'pending' &&
        b.permissions.canDecide &&
        (b.endsAt === null || Date.parse(b.endsAt) > nowMs),
    )
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt) || a.id.localeCompare(b.id))
    .map((booking) => ({
      booking,
      urgent:
        Date.parse(booking.startsAt) <= soonEnd.getTime() ||
        Date.parse(booking.createdAt) <= staleCutoff.getTime(),
    }));

  return { items, canReview: true };
}

/** Паритетный MSW-мок счётчиков раздела «Календарь» (`GET /calendar/counters`). */
export function mockCalendarCounters(
  meetings: MeetingsMockStore,
  resources: ResourcesMockStore,
  actor: MockActor,
  now = new Date(),
): CalendarCounters {
  const inv = mockCalendarInvitations(meetings, actor, now);
  const req = mockResourceApprovalRequests(resources, actor, now);
  const invitations = makeBuckets(inv.items.filter((i) => i.urgent).length, inv.items.length);
  const requests = makeBuckets(req.items.filter((i) => i.urgent).length, req.items.length);
  return {
    buckets: addUnreadBuckets(invitations, requests),
    invitations,
    requests,
    canReviewRequests: req.canReview,
  };
}
