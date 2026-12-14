import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../core/database/prisma.service.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { BOOKING_INCLUDE, type BookingWithRelations } from '../bookings/booking-include.js';
import { EVENT_INCLUDE, type CalendarEventWithRelations } from '../meetings/meetings.repository.js';
import type { PendingApprovalBookingSlice } from './calendar-counters.helpers.js';

/** Защитный предел выборки кандидатов приглашений и заявок на согласование. */
const CANDIDATE_LIMIT = 500;

/** Узкая проекция `pending`-броней для быстрого расчёта счётчика без тяжёлых JSONB-полей. */
const PENDING_BOOKING_COUNTER_SELECT = {
  id: true,
  status: true,
  linkedParentBookingId: true,
  startsAt: true,
  createdAt: true,
  resource: {
    select: {
      ownerUserId: true,
      type: { select: { accessJson: true, requiresApproval: true } },
    },
  },
  linkedChildBookings: {
    select: {
      status: true,
      resource: {
        select: {
          ownerUserId: true,
          type: { select: { accessJson: true, requiresApproval: true } },
        },
      },
    },
  },
} satisfies Prisma.ResourceBookingSelect;

/**
 * Репозиторий выборок для счётчиков и очередей модуля «Календарь» (#1495):
 * изолирует Prisma-запросы от `CalendarCountersService` (patterns.md: repository pattern).
 */
@Injectable()
export class CalendarCountersRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Активные типы ресурсов с включённым согласованием (`requiresApproval = true`). */
  async findApprovalTypes(): Promise<Array<{ accessJson: unknown }>> {
    return this.prisma.resourceType.findMany({
      where: { archivedAt: null, requiresApproval: true },
      select: { accessJson: true },
    });
  }

  /** Проверяет, закреплён ли пользователь как `ownerUserId` за ресурсом с `requiresApproval = true`. */
  async hasOwnedApprovalResource(userId: string): Promise<boolean> {
    const row = await this.prisma.resource.findFirst({
      where: {
        ownerUserId: userId,
        archivedAt: null,
        type: { archivedAt: null, requiresApproval: true },
      },
      select: { id: true },
    });
    return Boolean(row);
  }

  /** Возвращает названия ресурсов по списку ID для отображения в окне «Приглашения». */
  async findResourceNames(ids: readonly string[]): Promise<Array<{ id: string; name: string }>> {
    if (ids.length === 0) return [];
    return this.prisma.resource.findMany({
      where: { id: { in: [...ids] } },
      select: { id: true, name: true },
    });
  }

  /** Загружает встречи-кандидаты с возможными неотвеченными приглашениями пользователя. */
  async findCandidateInvitationEvents(
    userId: string,
    now: Date,
  ): Promise<CalendarEventWithRelations[]> {
    return this.prisma.calendarEvent.findMany({
      where: {
        cancelledAt: null,
        organizerId: { not: userId },
        OR: [
          { attendees: { some: { userId, rsvpStatus: 'pending' } } },
          { exceptions: { some: { isCancelled: false, overrideAttendeeIds: { has: userId } } } },
        ],
        AND: [
          {
            OR: [
              { recurrenceJson: { equals: Prisma.DbNull }, endsAt: { gt: now } },
              {
                recurrenceJson: { not: Prisma.DbNull },
                OR: [
                  { recurrenceUntil: null },
                  { recurrenceUntil: { gte: new Date(now.getTime() - 32 * 86_400_000) } },
                ],
              },
              {
                exceptions: {
                  some: { isCancelled: false, overrideEndsAt: { gt: now } },
                },
              },
            ],
          },
        ],
      },
      include: EVENT_INCLUDE,
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
      take: CANDIDATE_LIMIT,
    });
  }

  /** Узкий запрос актуальных `pending`-броней для расчёта счётчика. */
  async findPendingApprovalSlices(now: Date): Promise<PendingApprovalBookingSlice[]> {
    return this.prisma.resourceBooking.findMany({
      where: {
        linkedParentBookingId: null,
        status: 'pending',
        OR: [{ endsAt: null }, { endsAt: { gt: now } }],
        resource: { archivedAt: null, type: { archivedAt: null } },
      },
      select: PENDING_BOOKING_COUNTER_SELECT,
      orderBy: [{ startsAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      take: CANDIDATE_LIMIT,
    });
  }

  /** Полный запрос актуальных `pending`-броней для отображения окна «Заявки». */
  async findPendingApprovalFullRows(now: Date): Promise<BookingWithRelations[]> {
    return this.prisma.resourceBooking.findMany({
      where: {
        linkedParentBookingId: null,
        status: 'pending',
        OR: [{ endsAt: null }, { endsAt: { gt: now } }],
        resource: { archivedAt: null, type: { archivedAt: null } },
      },
      include: BOOKING_INCLUDE,
      orderBy: [{ startsAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      take: CANDIDATE_LIMIT,
    });
  }
}
