import {
  EMPTY_UNREAD_BUCKETS,
  expandRecurrence,
  type MeetingInterval,
  type MeetingRsvp,
  type RecurrenceRule,
  type ResourceAccessActor,
  type UnreadBuckets,
} from '@nodus/contracts';

import type { BookingWithRelations } from '../bookings/booking-include.js';
import type { CalendarAccessService } from '../calendar-access.service.js';
import {
  parseOverrideRsvp,
  parseRecurrenceRule,
  resolveOccurrence,
  type ResolvedOccurrence,
} from '../meetings/meeting-occurrence.helper.js';
import type { CalendarEventWithRelations } from '../meetings/meetings.repository.js';

/** Первичное быстрое окно разворота серий (14 дней — покрывает 99% реальных приглашений). */
const INVITATION_SHORT_HORIZON_MS = 14 * 86_400_000;
/** Полный горизонт поиска ближайшего неотвеченного вхождения повторяющейся серии (366 дней вперёд). */
const INVITATION_HORIZON_MS = 366 * 86_400_000;
/** Запас назад, чтобы учитывать уже начавшиеся, но ещё не завершённые встречи (`endsAt > now`). */
const INVITATION_LOOKBACK_MS = 24 * 3_600_000;

/** Узкий срез исключения встречи, достаточный для проверки статуса приглашения пользователя. */
export interface InvitationCounterExceptionSlice {
  occurrenceStart: Date;
  isCancelled: boolean;
  overrideStartsAt: Date | null;
  overrideEndsAt: Date | null;
  overrideIsCompanyEvent: boolean | null;
  overrideAttendeesSet: boolean;
  overrideAttendeeIds: string[];
  overrideRsvpJson: unknown;
}

/** Узкий срез встречи для быстрого расчёта счётчика без тяжёлых TEXT/JSONB-полей. */
export interface InvitationCounterEventSlice {
  id: string;
  organizerId: string;
  startsAt: Date;
  endsAt: Date;
  timezone: string;
  isCompanyEvent: boolean;
  recurrenceJson: unknown;
  cancelledAt: Date | null;
  attendees: Array<{ userId: string; rsvpStatus: string }>;
  exceptions: InvitationCounterExceptionSlice[];
}

/** Область полномочий актёра на согласование заявок ресурсов (для SQL-фильтрации очереди). */
export interface ReviewAuthorityScope {
  /** Имеет ли актёр вообще право согласовывать хотя бы один активный ресурс. */
  canReview: boolean;
  /** Полное право `calendar.manage_all` (видит все активные заявки). */
  canManageAll: boolean;
  /** Идентификатор текущего пользователя (`ownerUserId`). */
  userId: string;
  /** Активные типы с `requiresApproval = true`, где у актёра есть `canManageResources`. */
  manageableTypeIds: string[];
}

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

/** Результат быстрого поиска ближайшего неотвеченного периода встречи. */
interface MatchedPendingPeriod {
  period: MeetingInterval;
  effectiveStartsAtIso: string;
  effectiveStartsAtMs: number;
}

/**
 * Быстро проверяет за O(1), является ли конкретный базовый период актуальным неотвеченным
 * личным приглашением пользователя, без полного `resolveOccurrence` и повторных Zod-парсов.
 */
function matchPeriodForUser(
  event: InvitationCounterEventSlice,
  period: MeetingInterval,
  ex: InvitationCounterExceptionSlice | undefined,
  baseStatus: MeetingRsvp | null,
  userId: string,
  nowMs: number,
): MatchedPendingPeriod | null {
  if (ex?.isCancelled) return null;
  const isCompanyEvent = ex?.overrideIsCompanyEvent ?? event.isCompanyEvent;
  if (isCompanyEvent) return null;

  const effectiveEndsAtMs = ex?.overrideEndsAt
    ? ex.overrideEndsAt.getTime()
    : Date.parse(period.endsAt);
  if (effectiveEndsAtMs <= nowMs) return null;

  // Участник должен входить в состав вхождения (базовый или переопределённый исключением).
  if (ex?.overrideAttendeesSet) {
    if (!ex.overrideAttendeeIds.includes(userId)) return null;
  } else if (baseStatus === null) {
    return null;
  }

  const overrideRsvp = parseOverrideRsvp(ex?.overrideRsvpJson);
  const status: MeetingRsvp = overrideRsvp[userId]?.status ?? baseStatus ?? 'pending';
  if (status !== 'pending') return null;

  const effectiveStartsAtIso = ex?.overrideStartsAt
    ? ex.overrideStartsAt.toISOString()
    : period.startsAt;
  return {
    period,
    effectiveStartsAtIso,
    effectiveStartsAtMs: Date.parse(effectiveStartsAtIso),
  };
}

/** Разворачивает базовые интервалы серии в заданном окне по заранее распарсенному правилу. */
function expandIntervalsForRule(
  event: InvitationCounterEventSlice,
  rule: RecurrenceRule,
  fromMs: number,
  toMs: number,
): MeetingInterval[] {
  const durationMinutes = Math.max(
    1,
    Math.round((event.endsAt.getTime() - event.startsAt.getTime()) / 60_000),
  );
  return expandRecurrence({
    startsAt: event.startsAt.toISOString(),
    durationMinutes,
    rule,
    timezone: event.timezone,
    window: { from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString() },
  }).occurrences;
}

/**
 * Находит ближайшее будущее неотвеченное вхождение встречи с минимальным CPU (#1495):
 * - индексирует `exceptions` в `Map` один раз на событие (`O(E)`);
 * - парсит `recurrenceRule` один раз на событие;
 * - разворачивает серию ступенчато (сначала 14 дней, fallback на 366 дней только при пустом результате);
 * - останавливается на первом подходящем базовом вхождении, сравнивая с перенесёнными исключениями.
 */
function findNextPendingPeriod(
  event: InvitationCounterEventSlice,
  userId: string,
  now: Date,
): MatchedPendingPeriod | null {
  if (event.cancelledAt || event.organizerId === userId) return null;
  const nowMs = now.getTime();
  const baseRow = event.attendees.find((a) => a.userId === userId);
  const baseStatus = (baseRow?.rsvpStatus as MeetingRsvp | undefined) ?? null;

  const exByStart = new Map<string, InvitationCounterExceptionSlice>();
  for (const ex of event.exceptions) {
    exByStart.set(ex.occurrenceStart.toISOString(), ex);
  }

  const rule = parseRecurrenceRule(event.recurrenceJson);
  if (!rule) {
    const period: MeetingInterval = {
      startsAt: event.startsAt.toISOString(),
      endsAt: event.endsAt.toISOString(),
    };
    return matchPeriodForUser(
      event,
      period,
      exByStart.get(period.startsAt),
      baseStatus,
      userId,
      nowMs,
    );
  }

  // Сначала проверим перенесённые/переопределённые исключения, чьё окончание в будущем —
  // среди них может быть перенос из прошлого или на более раннюю дату, чем базовый слот.
  let bestException: MatchedPendingPeriod | null = null;
  for (const [stamp, ex] of exByStart) {
    if (ex.isCancelled || !ex.overrideEndsAt || ex.overrideEndsAt.getTime() <= nowMs) continue;
    const matched = matchPeriodForUser(
      event,
      { startsAt: stamp, endsAt: ex.overrideEndsAt.toISOString() },
      ex,
      baseStatus,
      userId,
      nowMs,
    );
    if (
      matched &&
      (!bestException || matched.effectiveStartsAtMs < bestException.effectiveStartsAtMs)
    ) {
      bestException = matched;
    }
  }

  const fromMs = nowMs - INVITATION_LOOKBACK_MS;
  const horizons = [nowMs + INVITATION_SHORT_HORIZON_MS, nowMs + INVITATION_HORIZON_MS];

  for (const toMs of horizons) {
    const periods = expandIntervalsForRule(event, rule, fromMs, toMs);
    let bestBase: MatchedPendingPeriod | null = null;
    for (const period of periods) {
      // Если уже найдено подходящее вхождение и текущий базовый слот без переноса не раньше него —
      // можно сразу остановиться (исключения с переносом назад уже учтены в `bestException`).
      const ex = exByStart.get(period.startsAt);
      if (
        bestBase &&
        !ex?.overrideStartsAt &&
        Date.parse(period.startsAt) >= bestBase.effectiveStartsAtMs
      ) {
        break;
      }
      const matched = matchPeriodForUser(event, period, ex, baseStatus, userId, nowMs);
      if (matched && (!bestBase || matched.effectiveStartsAtMs < bestBase.effectiveStartsAtMs)) {
        bestBase = matched;
        if (!ex?.overrideStartsAt) break;
      }
    }
    if (bestBase || (bestException && bestException.effectiveStartsAtMs <= toMs)) {
      return pickEarlier(bestBase, bestException);
    }
  }

  return bestException;
}

/** Выбирает более раннее из двух найденных вхождений. */
function pickEarlier(
  a: MatchedPendingPeriod | null,
  b: MatchedPendingPeriod | null,
): MatchedPendingPeriod | null {
  if (!a) return b;
  if (!b) return a;
  return a.effectiveStartsAtMs <= b.effectiveStartsAtMs ? a : b;
}

/**
 * Возвращает ISO-время начала ближайшего будущего неотвеченного приглашения пользователя
 * для быстрого расчёта `GET /calendar/counters` без сборки полного `ResolvedOccurrence`.
 */
export function findNextPendingInvitationStart(
  event: InvitationCounterEventSlice,
  userId: string,
  now: Date,
): string | null {
  return findNextPendingPeriod(event, userId, now)?.effectiveStartsAtIso ?? null;
}

/**
 * Находит ближайшее будущее неотвеченное (`pending`) вхождение встречи для пользователя (#1495):
 * - повторяющаяся серия сворачивается ровно в 1 ближайшую строку (а не 52);
 * - прошедшие встречи (`endsAt <= now`), отменённые вхождения и «События компании» исключаются;
 * - `resolveOccurrence` вызывается ровно один раз для найденного ближайшего вхождения.
 */
export function findNextPendingInvitation(
  event: CalendarEventWithRelations,
  userId: string,
  now: Date,
): ResolvedOccurrence | null {
  const matched = findNextPendingPeriod(event, userId, now);
  if (!matched) return null;
  return resolveOccurrence(event, matched.period);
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
