import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../core/database/prisma.service.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { BOOKING_INCLUDE, type BookingWithRelations } from '../bookings/booking-include.js';
import { EVENT_INCLUDE, type CalendarEventWithRelations } from '../meetings/meetings.repository.js';
import type {
  InvitationCounterEventSlice,
  PendingApprovalBookingSlice,
  ReviewAuthorityScope,
} from './calendar-counters.helpers.js';

/** Защитный предел выборки кандидатов приглашений и заявок на согласование. */
const CANDIDATE_LIMIT = 500;
/** Запас назад (24 ч) для уже начавшихся, но ещё не завершённых вхождений. */
const LOOKBACK_24H_MS = 24 * 3_600_000;
/** Запас назад (32 дня) для длинных вхождений повторяющихся серий с `recurrenceUntil`. */
const LOOKBACK_32D_MS = 32 * 86_400_000;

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
    where: { status: { in: ['pending', 'confirmed'] } },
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
 * Узкая проекция встречи для быстрого расчёта счётчика `GET /calendar/counters` (#1495):
 * не вычитывает `description`, `resourcesJson`, чужих участников и тяжёлые override-поля.
 */
function invitationCounterSelect(userId: string) {
  return {
    id: true,
    organizerId: true,
    startsAt: true,
    endsAt: true,
    timezone: true,
    isCompanyEvent: true,
    recurrenceJson: true,
    cancelledAt: true,
    attendees: {
      where: { userId },
      select: { userId: true, rsvpStatus: true },
    },
    exceptions: {
      select: {
        occurrenceStart: true,
        isCancelled: true,
        overrideStartsAt: true,
        overrideEndsAt: true,
        overrideIsCompanyEvent: true,
        overrideAttendeesSet: true,
        overrideAttendeeIds: true,
        overrideRsvpJson: true,
      },
    },
  } satisfies Prisma.CalendarEventSelect;
}

/** Базовый SQL-фильтр кандидатов приглашений (исключает чистые события компании и устаревшие исключения). */
function buildInvitationBaseWhere(userId: string, now: Date): Prisma.CalendarEventWhereInput {
  const lookback = new Date(now.getTime() - LOOKBACK_24H_MS);
  const activeExceptionTimeFilter: Prisma.CalendarEventExceptionWhereInput = {
    OR: [
      { overrideEndsAt: { gt: now } },
      { overrideEndsAt: null, occurrenceStart: { gte: lookback } },
    ],
  };
  return {
    cancelledAt: null,
    organizerId: { not: userId },
    AND: [
      {
        OR: [
          { isCompanyEvent: false },
          {
            exceptions: {
              some: {
                isCancelled: false,
                overrideIsCompanyEvent: false,
                ...activeExceptionTimeFilter,
              },
            },
          },
        ],
      },
      {
        OR: [
          { attendees: { some: { userId, rsvpStatus: 'pending' } } },
          {
            exceptions: {
              some: {
                isCancelled: false,
                overrideAttendeesSet: true,
                overrideAttendeeIds: { has: userId },
                NOT: { overrideIsCompanyEvent: true },
                ...activeExceptionTimeFilter,
              },
            },
          },
        ],
      },
    ],
  };
}

/** SQL-условие для одиночных будущих встреч-кандидатов. */
function buildSingleInvitationWhere(userId: string, now: Date): Prisma.CalendarEventWhereInput {
  return {
    AND: [
      buildInvitationBaseWhere(userId, now),
      { recurrenceJson: { equals: Prisma.DbNull } },
      {
        OR: [
          { endsAt: { gt: now } },
          { exceptions: { some: { isCancelled: false, overrideEndsAt: { gt: now } } } },
        ],
      },
    ],
  };
}

/** SQL-условие для повторяющихся серий-кандидатов. */
function buildRecurringInvitationWhere(userId: string, now: Date): Prisma.CalendarEventWhereInput {
  const lookback32d = new Date(now.getTime() - LOOKBACK_32D_MS);
  return {
    AND: [
      buildInvitationBaseWhere(userId, now),
      { recurrenceJson: { not: Prisma.DbNull } },
      {
        OR: [
          { recurrenceUntil: null },
          { recurrenceUntil: { gte: lookback32d } },
          { exceptions: { some: { isCancelled: false, overrideEndsAt: { gt: now } } } },
        ],
      },
    ],
  };
}

/** SQL-фильтр актуальных `pending`-броней в пределах полномочий текущего актёра. */
function buildPendingApprovalWhere(
  now: Date,
  scope: ReviewAuthorityScope,
): Prisma.ResourceBookingWhereInput {
  const base: Prisma.ResourceBookingWhereInput = {
    linkedParentBookingId: null,
    status: 'pending',
    OR: [{ endsAt: null }, { endsAt: { gt: now } }],
    resource: { archivedAt: null, type: { archivedAt: null } },
  };
  if (scope.canManageAll) return base;

  const ownerOrManaged: Prisma.ResourceWhereInput[] = [{ ownerUserId: scope.userId }];
  if (scope.manageableTypeIds.length > 0) {
    ownerOrManaged.push({ typeId: { in: scope.manageableTypeIds } });
  }

  const scopeBranches: Prisma.ResourceBookingWhereInput[] = [
    {
      resource: {
        ownerUserId: scope.userId,
        type: { requiresApproval: true },
      },
    },
    {
      linkedChildBookings: {
        some: {
          status: { in: ['pending', 'confirmed'] },
          resource: {
            archivedAt: null,
            type: { archivedAt: null, requiresApproval: true },
            OR: ownerOrManaged,
          },
        },
      },
    },
  ];
  if (scope.manageableTypeIds.length > 0) {
    scopeBranches.push({ resource: { typeId: { in: scope.manageableTypeIds } } });
  }

  return {
    ...base,
    AND: [{ OR: scopeBranches }],
  };
}

/**
 * Репозиторий выборок для счётчиков и очередей модуля «Календарь» (#1495):
 * изолирует Prisma-запросы от `CalendarCountersService` (patterns.md: repository pattern).
 */
@Injectable()
export class CalendarCountersRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Активные типы ресурсов с включённым согласованием (`requiresApproval = true`). */
  async findApprovalTypes(): Promise<Array<{ id: string; accessJson: unknown }>> {
    return this.prisma.resourceType.findMany({
      where: { archivedAt: null, requiresApproval: true },
      select: { id: true, accessJson: true },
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

  /**
   * Узкая выборка встреч-кандидатов для быстрого расчёта счётчика `GET /calendar/counters`:
   * разделяет одиночные встречи и серии, чтобы старые серии с `count` не вытесняли свежие приглашения.
   */
  async findCandidateInvitationSlices(
    userId: string,
    now: Date,
  ): Promise<InvitationCounterEventSlice[]> {
    const select = invitationCounterSelect(userId);
    const [singles, recurring] = await Promise.all([
      this.prisma.calendarEvent.findMany({
        where: buildSingleInvitationWhere(userId, now),
        select,
        orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
        take: CANDIDATE_LIMIT,
      }),
      this.prisma.calendarEvent.findMany({
        where: buildRecurringInvitationWhere(userId, now),
        select,
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
        take: CANDIDATE_LIMIT,
      }),
    ]);
    return [...singles, ...recurring];
  }

  /** Полная выборка встреч-кандидатов для отображения списка в окне «Приглашения». */
  async findCandidateInvitationEvents(
    userId: string,
    now: Date,
  ): Promise<CalendarEventWithRelations[]> {
    const [singles, recurring] = await Promise.all([
      this.prisma.calendarEvent.findMany({
        where: buildSingleInvitationWhere(userId, now),
        include: EVENT_INCLUDE,
        orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
        take: CANDIDATE_LIMIT,
      }),
      this.prisma.calendarEvent.findMany({
        where: buildRecurringInvitationWhere(userId, now),
        include: EVENT_INCLUDE,
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
        take: CANDIDATE_LIMIT,
      }),
    ]);
    return [...singles, ...recurring];
  }

  /** Узкий запрос актуальных `pending`-броней в пределах прав актёра для расчёта счётчика. */
  async findPendingApprovalSlices(
    now: Date,
    scope: ReviewAuthorityScope,
  ): Promise<PendingApprovalBookingSlice[]> {
    return this.prisma.resourceBooking.findMany({
      where: buildPendingApprovalWhere(now, scope),
      select: PENDING_BOOKING_COUNTER_SELECT,
      orderBy: [{ startsAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      take: CANDIDATE_LIMIT,
    });
  }

  /** Полный запрос актуальных `pending`-броней в пределах прав актёра для окна «Заявки». */
  async findPendingApprovalFullRows(
    now: Date,
    scope: ReviewAuthorityScope,
  ): Promise<BookingWithRelations[]> {
    return this.prisma.resourceBooking.findMany({
      where: buildPendingApprovalWhere(now, scope),
      include: BOOKING_INCLUDE,
      orderBy: [{ startsAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      take: CANDIDATE_LIMIT,
    });
  }
}
