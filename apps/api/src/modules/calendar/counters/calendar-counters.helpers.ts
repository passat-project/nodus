import {
  EMPTY_UNREAD_BUCKETS,
  type ResourceAccessActor,
  type UnreadBuckets,
} from '@nodus/contracts';

import type { BookingWithRelations } from '../bookings/booking-include.js';
import type { CalendarAccessService } from '../calendar-access.service.js';
import {
  expandBaseIntervals,
  resolveOccurrence,
  type ResolvedOccurrence,
} from '../meetings/meeting-occurrence.helper.js';
import type { CalendarEventWithRelations } from '../meetings/meetings.repository.js';

/** Горизонт поиска ближайшего неотвеченного вхождения повторяющейся серии (366 дней вперёд). */
const INVITATION_HORIZON_MS = 366 * 86_400_000;
/** Запас назад, чтобы учитывать уже начавшиеся, но ещё не завершённые встречи (`endsAt > now`). */
const INVITATION_LOOKBACK_MS = 24 * 3_600_000;

/** Минимальный срез брони ресурса для проверки права `canDecide` и расчёта счётчика заявок. */
export interface PendingApprovalBookingSlice {
  id: string;
  status: string;
  linkedParentBookingId: string | null;
  startsAt: Date;
  createdAt: Date;
  resource: {
    ownerUserId: string | null;
    type: {
      accessJson: unknown;
      requiresApproval: boolean;
    };
  };
  linkedChildBookings: Array<{
    status: string;
    resource: {
      ownerUserId: string | null;
      type: {
        accessJson: unknown;
        requiresApproval: boolean;
      };
    };
  }>;
}

/**
 * Находит ближайшее будущее неотвеченное (`pending`) вхождение встречи для пользователя (#1495):
 * - повторяющаяся серия сворачивается ровно в 1 ближайшую строку (а не 52);
 * - прошедшие встречи (`endsAt <= now`), отменённые вхождения и «События компании» исключаются;
 * - сам организатор никогда не получает собственную встречу в «Приглашения».
 */
export function findNextPendingInvitation(
  event: CalendarEventWithRelations,
  userId: string,
  now: Date,
): ResolvedOccurrence | null {
  if (event.cancelledAt || event.organizerId === userId) return null;
  const nowMs = now.getTime();

  if (!event.recurrenceJson) {
    if (event.endsAt.getTime() <= nowMs) return null;
    const occ = resolveOccurrence(event, {
      startsAt: event.startsAt.toISOString(),
      endsAt: event.endsAt.toISOString(),
    });
    return isPendingInvitationForUser(occ, userId, nowMs) ? occ : null;
  }

  const window = {
    from: new Date(nowMs - INVITATION_LOOKBACK_MS).toISOString(),
    to: new Date(nowMs + INVITATION_HORIZON_MS).toISOString(),
  };
  const periods = expandBaseIntervals(event, window);
  const seen = new Set(periods.map((p) => p.startsAt));
  // Учитываем вхождения, перенесённые в будущее из прошлого или за пределы базового правила.
  for (const ex of event.exceptions) {
    const stamp = ex.occurrenceStart.toISOString();
    if (
      !seen.has(stamp) &&
      !ex.isCancelled &&
      ex.overrideEndsAt &&
      ex.overrideEndsAt.getTime() > nowMs
    ) {
      periods.push({ startsAt: stamp, endsAt: ex.overrideEndsAt.toISOString() });
    }
  }

  const resolved = periods
    .map((p) => resolveOccurrence(event, p))
    .filter((occ) => isPendingInvitationForUser(occ, userId, nowMs))
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));

  return resolved[0] ?? null;
}

/** Проверяет, является ли конкретное вхождение актуальным неотвеченным личным приглашением. */
function isPendingInvitationForUser(
  occ: ResolvedOccurrence,
  userId: string,
  nowMs: number,
): boolean {
  if (occ.cancelledAt || occ.isCompanyEvent) return false;
  if (Date.parse(occ.endsAt) <= nowMs) return false;
  const att = occ.attendees.find((a) => a.userId === userId);
  return att?.status === 'pending';
}

/** Проверяет, попадает ли приглашение в красный (срочный) уровень — ≤ 1 рабочего дня до начала. */
export function isInvitationUrgent(startsAtIso: string, soonEndUtc: Date): boolean {
  return Date.parse(startsAtIso) <= soonEndUtc.getTime();
}

/**
 * Проверяет, попадает ли заявка на согласование ресурса в красный (срочный) уровень:
 * начало брони ≤ 1 рабочего дня ИЛИ заявка ждёт решения ответственного > 24 ч.
 */
export function isApprovalRequestUrgent(
  booking: { startsAt: Date; createdAt: Date },
  soonEndUtc: Date,
  staleCutoff: Date,
): boolean {
  return (
    booking.startsAt.getTime() <= soonEndUtc.getTime() ||
    booking.createdAt.getTime() <= staleCutoff.getTime()
  );
}

/** Собирает 4-уровневый счётчик `UnreadBuckets` из числа срочных (`important`) и общего числа. */
export function buildCalendarBuckets(urgentCount: number, totalCount: number): UnreadBuckets {
  if (totalCount <= 0) return { ...EMPTY_UNREAD_BUCKETS };
  const important = Math.min(Math.max(0, urgentCount), totalCount);
  const normal = Math.max(0, totalCount - important);
  return { urgent: 0, important, normal, quiet: 0 };
}

/**
 * Проверяет право актёра согласовать/отклонить конкретную `pending`-бронь (1:1 с `BookingPresenterService`
 * и `ResourceBookingActionsService.decide`). Гарантирует совпадение счётчика и очереди со строками UI.
 */
export function canActorDecideBooking(
  access: CalendarAccessService,
  actor: ResourceAccessActor,
  row: PendingApprovalBookingSlice | BookingWithRelations,
): boolean {
  if (row.linkedParentBookingId !== null || row.status !== 'pending') return false;
  const viewer = access.viewerFor(row.resource.type.accessJson, actor);
  const activeChild =
    row.linkedChildBookings.find((c) => c.status === 'pending' || c.status === 'confirmed') ?? null;
  const linkedViewer = activeChild
    ? access.viewerFor(activeChild.resource.type.accessJson, actor)
    : null;
  return access.canDecide({
    actor,
    viewer,
    resourceOwnerId: row.resource.ownerUserId,
    linkedResourceOwnerId: activeChild?.resource.ownerUserId ?? null,
    requiresApproval: row.resource.type.requiresApproval,
    linkedRequiresApproval: activeChild?.resource.type.requiresApproval ?? false,
    linkedViewer,
  });
}
