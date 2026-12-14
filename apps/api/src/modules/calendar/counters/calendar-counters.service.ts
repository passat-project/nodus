import { Inject, Injectable } from '@nestjs/common';
import {
  addUnreadBuckets,
  COUNTER_THRESHOLDS,
  EMPTY_UNREAD_BUCKETS,
  staleThresholdCutoff,
  workdayDeadlineCutoff,
  type AuthUser,
  type CalendarCounters,
  type CalendarInvitationItem,
  type CalendarInvitationsResponse,
  type ResourceAccessActor,
  type ResourceApprovalRequestsResponse,
} from '@nodus/contracts';

import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { BookingPresenterService } from '../bookings/booking-presenter.service.js';
import { CalendarAccessService } from '../calendar-access.service.js';
import {
  buildCalendarBuckets,
  canActorDecideBooking,
  findNextPendingInvitation,
  findNextPendingInvitationStart,
  isApprovalRequestUrgent,
  isInvitationUrgent,
  type ReviewAuthorityScope,
} from './calendar-counters.helpers.js';
import { CalendarCountersRepository } from './calendar-counters.repository.js';

/**
 * Единый сервис счётчиков и очередей действий модуля «Календарь» (#1495, #1416):
 * - `GET /api/v1/calendar/counters` — 4-уровневые счётчики для рейки, вкладок и кнопок шапки;
 * - `GET /api/v1/calendar/invitations` — модальное окно «Приглашения» (1 строка на серию);
 * - `GET /api/v1/resources/approval-requests` — модальное окно «Заявки» для ответственных за ресурсы.
 */
@Injectable()
export class CalendarCountersService {
  constructor(
    private readonly repo: CalendarCountersRepository,
    private readonly access: CalendarAccessService,
    private readonly presenter: BookingPresenterService,
    @Inject(USER_PROFILE_READER) private readonly users: UserProfileReader,
  ) {}

  /** Сводка 4-уровневых счётчиков модуля «Календарь» по порогам `COUNTER_THRESHOLDS`. */
  async getCounters(user: AuthUser, now = new Date()): Promise<CalendarCounters> {
    const actor = await this.access.resolveActor(user);
    const inviteSoonEnd = workdayDeadlineCutoff(
      now,
      COUNTER_THRESHOLDS.CALENDAR_INVITE_SOON_HOURS,
    ).endUtc;
    const bookingSoonEnd = workdayDeadlineCutoff(
      now,
      COUNTER_THRESHOLDS.RESOURCE_BOOKING_SOON_HOURS,
    ).endUtc;
    const bookingStaleCutoff = staleThresholdCutoff(
      now,
      COUNTER_THRESHOLDS.RESOURCE_BOOKING_STALE_HOURS,
    );

    const [candidateEvents, reviewScope] = await Promise.all([
      this.repo.findCandidateInvitationSlices(user.id, now),
      this.resolveReviewScope(actor),
    ]);

    let invTotal = 0;
    let invUrgent = 0;
    for (const event of candidateEvents) {
      const nextStartsAt = findNextPendingInvitationStart(event, user.id, now);
      if (!nextStartsAt) continue;
      invTotal += 1;
      if (isInvitationUrgent(nextStartsAt, inviteSoonEnd)) invUrgent += 1;
    }
    const invitations = buildCalendarBuckets(invUrgent, invTotal);

    let requests = { ...EMPTY_UNREAD_BUCKETS };
    if (reviewScope.canReview) {
      const pendingRows = await this.repo.findPendingApprovalSlices(now, reviewScope);
      let reqTotal = 0;
      let reqUrgent = 0;
      for (const row of pendingRows) {
        if (!canActorDecideBooking(this.access, actor, row)) continue;
        reqTotal += 1;
        if (isApprovalRequestUrgent(row, bookingSoonEnd, bookingStaleCutoff)) reqUrgent += 1;
      }
      requests = buildCalendarBuckets(reqUrgent, reqTotal);
    }

    return {
      buckets: addUnreadBuckets(invitations, requests),
      invitations,
      requests,
      canReviewRequests: reviewScope.canReview,
    };
  }

  /** Список будущих неотвеченных приглашений пользователя (повторяющаяся серия = 1 строка). */
  async listInvitations(user: AuthUser, now = new Date()): Promise<CalendarInvitationsResponse> {
    const soonEnd = workdayDeadlineCutoff(
      now,
      COUNTER_THRESHOLDS.CALENDAR_INVITE_SOON_HOURS,
    ).endUtc;
    const events = await this.repo.findCandidateInvitationEvents(user.id, now);
    const matched = events
      .map((event) => findNextPendingInvitation(event, user.id, now))
      .filter((occ): occ is NonNullable<typeof occ> => occ !== null)
      .sort(
        (a, b) =>
          Date.parse(a.startsAt) - Date.parse(b.startsAt) || a.event.id.localeCompare(b.event.id),
      );

    if (matched.length === 0) return { items: [] };

    // Исключаем ресурсы, пропущенные по conflictPolicy ('skip') или откреплённые/отклонённые.
    const activeResourceIdsByOcc = matched.map((occ) =>
      occ.resources
        .filter(
          (r) =>
            !occ.skippedResourceIds.has(r.resourceId) && !occ.detachedResourceIds.has(r.resourceId),
        )
        .map((r) => r.resourceId),
    );
    const organizerIds = [...new Set(matched.map((occ) => occ.event.organizerId))];
    const resourceIds = [...new Set(activeResourceIdsByOcc.flat())];
    const [organizerRefs, resourceRows] = await Promise.all([
      this.users.findRefs(organizerIds),
      this.repo.findResourceNames(resourceIds),
    ]);

    const organizerMap = new Map(organizerRefs.map((u) => [u.id, u]));
    const resourceNameMap = new Map(resourceRows.map((r) => [r.id, r.name]));

    const items: CalendarInvitationItem[] = matched.map((occ, index) => {
      const organizer = organizerMap.get(occ.event.organizerId) ?? {
        id: occ.event.organizerId,
        displayName: 'Сотрудник',
        avatarUrl: null,
      };
      const resourceNames = [
        ...new Set(
          (activeResourceIdsByOcc[index] ?? [])
            .map((resourceId) => resourceNameMap.get(resourceId))
            .filter((name): name is string => Boolean(name)),
        ),
      ];
      return {
        eventId: occ.event.id,
        occurrenceStart: occ.occurrenceStart,
        title: occ.title,
        startsAt: occ.startsAt,
        endsAt: occ.endsAt,
        allDay: occ.allDay,
        visibility: occ.visibility,
        repeating: occ.recurrence !== null,
        recurrence: occ.recurrence,
        organizer,
        attendeesCount: Math.max(1, occ.attendees.length),
        resourceNames,
        urgent: isInvitationUrgent(occ.startsAt, soonEnd),
      };
    });

    return { items };
  }

  /** Список актуальных заявок на бронирование ресурсов, доступных пользователю для согласования. */
  async listApprovalRequests(
    user: AuthUser,
    now = new Date(),
  ): Promise<ResourceApprovalRequestsResponse> {
    const actor = await this.access.resolveActor(user);
    const reviewScope = await this.resolveReviewScope(actor);
    if (!reviewScope.canReview) return { items: [], canReview: false };

    const soonEnd = workdayDeadlineCutoff(
      now,
      COUNTER_THRESHOLDS.RESOURCE_BOOKING_SOON_HOURS,
    ).endUtc;
    const staleCutoff = staleThresholdCutoff(now, COUNTER_THRESHOLDS.RESOURCE_BOOKING_STALE_HOURS);

    const rows = await this.repo.findPendingApprovalFullRows(now, reviewScope);
    const allowed = rows.filter((row) => canActorDecideBooking(this.access, actor, row));
    if (allowed.length === 0) return { items: [], canReview: true };

    const presented = await this.presenter.presentMany(allowed, user, actor);
    return {
      canReview: true,
      items: presented.map((booking, index) => ({
        booking,
        urgent: isApprovalRequestUrgent(allowed[index]!, soonEnd, staleCutoff),
      })),
    };
  }

  /**
   * Вычисляет область полномочий актёра для SQL-фильтрации очереди заявок:
   * при отсутствии прав (`canReview = false`) запросы к `resource_bookings` не выполняются.
   */
  private async resolveReviewScope(actor: ResourceAccessActor): Promise<ReviewAuthorityScope> {
    if (actor.canManageAll) {
      return {
        canReview: true,
        canManageAll: true,
        userId: actor.userId,
        manageableTypeIds: [],
      };
    }
    const [approvalTypes, ownedApprovalResource] = await Promise.all([
      this.repo.findApprovalTypes(),
      this.repo.hasOwnedApprovalResource(actor.userId),
    ]);
    const manageableTypeIds = approvalTypes
      .filter((type) => this.access.viewerFor(type.accessJson, actor).canManageResources)
      .map((type) => type.id);
    return {
      canReview: ownedApprovalResource || manageableTypeIds.length > 0,
      canManageAll: false,
      userId: actor.userId,
      manageableTypeIds,
    };
  }
}
