import { Injectable } from '@nestjs/common';
import {
  shiftCalendarDate,
  type AuthUser,
  type DashboardSourceKind,
  type WidgetQueryBody,
  type WidgetQueryResult,
} from '@nodus/contracts';

import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import type { DashboardSourceProvider } from '../../../core/ports/dashboard-source.port.js';
import { ResourceBookingsRepository } from '../bookings/resource-bookings.repository.js';
import {
  buildMeetingResourcesDto,
  expandEventInWindow,
} from '../meetings/meeting-occurrence.helper.js';
import { MeetingsRepository } from '../meetings/meetings.repository.js';
import { ResourcesRepository } from '../resources/resources.repository.js';

/** Часовой пояс компании для расчёта границ «Сегодня» (Минск, UTC+3). */
const MINSK_OFFSET_MS = 3 * 3_600_000;

/** Вычисляет UTC-границы текущих суток `[00:00, 24:00)` в `Europe/Minsk`. */
function minskTodayWindow(now = new Date()): { from: Date; to: Date } {
  const dateStr = new Date(now.getTime() + MINSK_OFFSET_MS).toISOString().slice(0, 10);
  const nextDateStr = shiftCalendarDate(dateStr, 1);
  const from = new Date(Date.parse(`${dateStr}T00:00:00.000Z`) - MINSK_OFFSET_MS);
  const to = new Date(Date.parse(`${nextDateStr}T00:00:00.000Z`) - MINSK_OFFSET_MS);
  return { from, to };
}

/**
 * Провайдер BI-виджета Главной «Сегодня в календаре» (`calendar_today`, #471 Р7, ADR-0058):
 * отдаёт до 5 ближайших встреч (с `rsvp !== 'declined'`) и активных срочных броней на сегодня,
 * а также счётчики непринятых приглашений и активных броней сотрудника.
 */
@Injectable()
export class CalendarDashboardProvider implements DashboardSourceProvider {
  readonly dashboardSourceKind: DashboardSourceKind = 'calendar';

  constructor(
    private readonly meetingsRepo: MeetingsRepository,
    private readonly bookingsRepo: ResourceBookingsRepository,
    private readonly resourcesRepo: ResourcesRepository,
    private readonly flags: FeatureFlagService,
  ) {}

  async isAvailable(): Promise<boolean> {
    return this.flags.isEnabled('calendar');
  }

  async execute(query: WidgetQueryBody, actor: AuthUser): Promise<WidgetQueryResult> {
    const generatedAt = new Date().toISOString();
    if (!(await this.isAvailable())) {
      return { status: 'module_disabled', generatedAt, data: null };
    }
    if (query.kind !== 'calendar_today') {
      return { status: 'empty', generatedAt, data: null };
    }

    const now = new Date();
    const { from, to } = minskTodayWindow(now);
    const windowIso = { from: from.toISOString(), to: to.toISOString() };
    // Счётчик непринятых приглашений считается на горизонте 93 дней с дедупликацией по event.id.
    const invitesHorizonTo = new Date(Math.max(to.getTime(), now.getTime() + 93 * 86_400_000));
    const invitesWindowIso = { from: now.toISOString(), to: invitesHorizonTo.toISOString() };
    const showBookings = query.showResourceBookings !== false;

    const [events, rawBookings] = await Promise.all([
      this.meetingsRepo.findInWindow(from, invitesHorizonTo, {
        userIds: [actor.id],
        includeCompany: true,
      }),
      this.bookingsRepo.findInWindow({ from, to, holderUserId: actor.id, includeCancelled: false }),
    ]);

    const todayOccurrences = events.flatMap((e) => expandEventInWindow(e, windowIso));
    const pendingEventIds = new Set<string>();
    for (const ev of events) {
      for (const occ of expandEventInWindow(ev, invitesWindowIso)) {
        if (occ.isCompanyEvent || Date.parse(occ.endsAt) <= now.getTime()) continue;
        const me = occ.attendees.find((a) => a.userId === actor.id);
        if (me?.status === 'pending') {
          pendingEventIds.add(ev.id);
          break;
        }
      }
    }
    const pendingInvitesCount = pendingEventIds.size;

    const eventIds = [...new Set(todayOccurrences.map((o) => o.event.id))];
    const occDates = [...new Set(todayOccurrences.map((o) => o.occurrenceStart))].map(
      (s) => new Date(s),
    );
    const [eventBookings, allResources] = await Promise.all([
      this.meetingsRepo.findBookingsForWindow(eventIds, occDates),
      eventIds.length > 0
        ? this.resourcesRepo.findAll({ includeArchived: true })
        : Promise.resolve([]),
    ]);
    const resourceNames = new Map(allResources.map((r) => [r.id, r.name]));

    const meetingItems: Array<{
      id: string;
      kind: 'meeting' | 'booking';
      title: string;
      startsAt: string;
      endsAt: string;
      occurrenceStart?: string;
      allDay: boolean;
      locationLabel: string | null;
      rsvpStatus: 'pending' | 'accepted' | 'tentative' | 'declined' | null;
    }> = [];

    for (const occ of todayOccurrences) {
      const me = occ.attendees.find((a) => a.userId === actor.id);
      if (!me && !occ.isCompanyEvent) continue;
      if (me?.status === 'declined') continue;
      const resDto = buildMeetingResourcesDto(occ, eventBookings, resourceNames);
      const activeLocation = resDto.find((r) => r.status === 'confirmed' || r.status === 'pending');
      meetingItems.push({
        id: occ.event.id,
        kind: 'meeting',
        title: occ.title,
        startsAt: occ.startsAt,
        endsAt: occ.endsAt,
        occurrenceStart: occ.occurrenceStart,
        allDay: occ.allDay,
        locationLabel: activeLocation?.resourceName ?? null,
        rsvpStatus: me?.status ?? null,
      });
    }

    // Активные срочные брони (без дублирования броней, уже привязанных к встречам дня).
    const activeBookings = rawBookings.filter(
      (b) =>
        (b.status === 'confirmed' || b.status === 'pending') && b.linkedParentBookingId === null,
    );
    const activeResourceBookingsCount = activeBookings.length;
    const standaloneBookings = showBookings
      ? activeBookings
          .filter((b) => b.eventId === null && b.endsAt !== null)
          .map((b) => ({
            id: b.id,
            kind: 'booking' as const,
            title: b.title,
            startsAt: b.startsAt.toISOString(),
            endsAt: b.endsAt!.toISOString(),
            allDay: false,
            locationLabel: b.resource.name,
            rsvpStatus: null,
          }))
      : [];

    const combined = [...meetingItems, ...standaloneBookings]
      .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt) || a.id.localeCompare(b.id))
      .slice(0, 5);

    return {
      status: 'ok',
      generatedAt,
      data: {
        kind: 'calendar_today',
        items: combined,
        pendingInvitesCount,
        activeResourceBookingsCount,
      },
    };
  }
}
