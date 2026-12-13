import {
  expandRecurrence,
  meetingResourceInputSchema,
  recurrenceRuleSchema,
  type CalendarWindow,
  type MeetingInterval,
  type MeetingResourceInput,
  type MeetingRsvp,
  type RecurrenceRule,
} from '@nodus/contracts';

import type { CalendarEventWithRelations } from './meetings.repository.js';

/** Запись индивидуального ответа RSVP в `override_rsvp_json` исключения. */
export interface OverrideRsvpRecord {
  status: MeetingRsvp;
  comment: string | null;
  respondedAt?: string;
}

/** Развёрнутое конкретное вхождение встречи с применёнными исключениями. */
export interface ResolvedOccurrence {
  event: CalendarEventWithRelations;
  occurrenceStart: string;
  startsAt: string;
  endsAt: string;
  allDay: boolean;
  title: string;
  description: string | null;
  visibility: 'default' | 'private';
  isCompanyEvent: boolean;
  recurrence: RecurrenceRule | null;
  reminderMinutes: number[];
  resources: MeetingResourceInput[];
  skippedResourceIds: ReadonlySet<string>;
  detachedResourceIds: ReadonlySet<string>;
  cancelledAt: string | null;
  cancellationReason: string | null;
  /** Все участники вхождения (включая организатора с `accepted` и откликнувшихся на событие компании). */
  attendees: Array<{ userId: string; status: MeetingRsvp; comment: string | null }>;
}

/** Безопасный разбор правила повторения из JSONB. */
export function parseRecurrenceRule(raw: unknown): RecurrenceRule | null {
  if (!raw) return null;
  const parsed = recurrenceRuleSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** Безопасный разбор декларативного списка ресурсов встречи из JSONB. */
export function parseMeetingResources(raw: unknown): MeetingResourceInput[] {
  if (!Array.isArray(raw)) return [];
  const parsed = meetingResourceInputSchema.array().safeParse(raw);
  return parsed.success ? parsed.data : [];
}

/** Безопасный разбор карты переопределённых RSVP-ответов исключения из JSONB. */
export function parseOverrideRsvp(raw: unknown): Record<string, OverrideRsvpRecord> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return raw as Record<string, OverrideRsvpRecord>;
}

/** Проверяет пересечение полуоткрытых интервалов `[aStart, aEnd)` и `[bStart, bEnd)`. */
export function isoIntervalsOverlap(
  aStart: string,
  aEnd: string,
  bStart: string,
  bEnd: string,
): boolean {
  return Date.parse(aStart) < Date.parse(bEnd) && Date.parse(bStart) < Date.parse(aEnd);
}

/** Разворачивает базовые интервалы встречи (одиночной или серии) в заданном окне. */
export function expandBaseIntervals(
  event: CalendarEventWithRelations,
  window?: CalendarWindow,
): MeetingInterval[] {
  const startsAt = event.startsAt.toISOString();
  const endsAt = event.endsAt.toISOString();
  const rule = parseRecurrenceRule(event.recurrenceJson);
  if (!rule) return [{ startsAt, endsAt }];
  const durationMinutes = Math.max(
    1,
    Math.round((event.endsAt.getTime() - event.startsAt.getTime()) / 60_000),
  );
  return expandRecurrence({
    startsAt,
    durationMinutes,
    rule,
    timezone: event.timezone,
    window,
  }).occurrences;
}

/** Собирает эффективное вхождение встречи, накладывая исключение (если оно есть). */
export function resolveOccurrence(
  event: CalendarEventWithRelations,
  period: MeetingInterval,
): ResolvedOccurrence {
  const occIso = period.startsAt;
  const ex = event.exceptions.find((item) => item.occurrenceStart.toISOString() === occIso);
  const recurrence = parseRecurrenceRule(event.recurrenceJson);
  const baseResources = parseMeetingResources(event.resourcesJson);
  const resources =
    ex?.overrideResourcesJson != null
      ? parseMeetingResources(ex.overrideResourcesJson)
      : baseResources;
  const isCompanyEvent = ex?.overrideIsCompanyEvent ?? event.isCompanyEvent;
  const overrideRsvp = parseOverrideRsvp(ex?.overrideRsvpJson);
  const baseAttendeeMap = new Map(event.attendees.map((a) => [a.userId, a]));

  const participantIds = new Set<string>([event.organizerId]);
  if (ex?.overrideAttendeesSet) {
    for (const uid of ex.overrideAttendeeIds) participantIds.add(uid);
  } else {
    for (const a of event.attendees) participantIds.add(a.userId);
  }
  if (isCompanyEvent) {
    for (const a of event.attendees) participantIds.add(a.userId);
    for (const uid of Object.keys(overrideRsvp)) participantIds.add(uid);
  }

  const attendees = [...participantIds].map((userId) => {
    if (userId === event.organizerId) {
      return { userId, status: 'accepted' as MeetingRsvp, comment: null };
    }
    const overridden = overrideRsvp[userId];
    if (overridden) {
      return { userId, status: overridden.status, comment: overridden.comment ?? null };
    }
    const base = baseAttendeeMap.get(userId);
    return {
      userId,
      status: (base?.rsvpStatus as MeetingRsvp | undefined) ?? 'pending',
      comment: base?.rsvpComment ?? null,
    };
  });

  const cancelledAt = ex?.isCancelled
    ? (ex.cancelledAt ?? ex.updatedAt).toISOString()
    : (event.cancelledAt?.toISOString() ?? null);
  const cancellationReason = ex?.isCancelled
    ? (ex.cancellationReason ?? null)
    : (event.cancellationReason ?? null);

  return {
    event,
    occurrenceStart: occIso,
    startsAt: ex?.overrideStartsAt ? ex.overrideStartsAt.toISOString() : period.startsAt,
    endsAt: ex?.overrideEndsAt ? ex.overrideEndsAt.toISOString() : period.endsAt,
    allDay: ex?.overrideAllDay ?? event.allDay,
    title: ex?.overrideTitle ?? event.title,
    description: ex?.overrideDescriptionSet ? (ex.overrideDescription ?? null) : event.description,
    visibility: (ex?.overrideVisibility ?? event.visibility) as 'default' | 'private',
    isCompanyEvent,
    recurrence,
    reminderMinutes: ex?.overrideRemindersSet ? ex.overrideReminderMinutes : event.reminderMinutes,
    resources,
    skippedResourceIds: new Set(ex?.skippedResourceIds ?? []),
    detachedResourceIds: new Set(ex?.detachedResourceIds ?? []),
    cancelledAt,
    cancellationReason,
    attendees,
  };
}

/** Разворачивает все активные вхождения встречи в окне `[from, to)` с учётом перенесённых исключений. */
export function expandEventInWindow(
  event: CalendarEventWithRelations,
  window: CalendarWindow,
): ResolvedOccurrence[] {
  if (event.cancelledAt) return [];
  const periods = expandBaseIntervals(event, window);
  const seen = new Set(periods.map((p) => p.startsAt));
  for (const ex of event.exceptions) {
    const stamp = ex.occurrenceStart.toISOString();
    if (!seen.has(stamp) && !ex.isCancelled && ex.overrideStartsAt && ex.overrideEndsAt) {
      periods.push({ startsAt: stamp, endsAt: ex.overrideEndsAt.toISOString() });
    }
  }
  return periods
    .map((p) => resolveOccurrence(event, p))
    .filter(
      (occ) =>
        !occ.cancelledAt && isoIntervalsOverlap(occ.startsAt, occ.endsAt, window.from, window.to),
    );
}

/** Находит конкретное вхождение встречи по `occurrenceStart` или ближайшее актуальное. */
export function resolveTargetOccurrence(
  event: CalendarEventWithRelations,
  occurrenceStart?: string,
  now = new Date(),
): ResolvedOccurrence | null {
  if (occurrenceStart) {
    const targetMs = Date.parse(occurrenceStart);
    const periods = expandBaseIntervals(event, {
      from: new Date(targetMs - 1000).toISOString(),
      to: new Date(targetMs + 2000).toISOString(),
    });
    const matched = periods.find((p) => Date.parse(p.startsAt) === targetMs);
    if (matched) return resolveOccurrence(event, matched);
    // Поддержка сохранённого исключения (например, после сдвига/отмены).
    const ex = event.exceptions.find((e) => e.occurrenceStart.getTime() === targetMs);
    if (ex) {
      const durationMs = event.endsAt.getTime() - event.startsAt.getTime();
      return resolveOccurrence(event, {
        startsAt: ex.occurrenceStart.toISOString(),
        endsAt: new Date(ex.occurrenceStart.getTime() + durationMs).toISOString(),
      });
    }
    return null;
  }

  const nowMs = now.getTime();
  const futurePeriods = expandBaseIntervals(event, {
    from: new Date(nowMs - 86_400_000).toISOString(),
    to: new Date(nowMs + 366 * 86_400_000).toISOString(),
  });
  for (const period of futurePeriods) {
    const resolved = resolveOccurrence(event, period);
    if (!resolved.cancelledAt && Date.parse(resolved.endsAt) > nowMs) {
      return resolved;
    }
  }
  const firstPeriod = expandBaseIntervals(event)[0] ?? {
    startsAt: event.startsAt.toISOString(),
    endsAt: event.endsAt.toISOString(),
  };
  return resolveOccurrence(event, firstPeriod);
}

/**
 * Вычисляет остаток `count` для хвоста серии при разбиении `scope: 'following'` (#471, отчёт UI п.4):
 * считает число вхождений до `splitOccurrenceStart` и вычитает из исходного `rule.count`.
 */
export function computeTailRecurrenceRule(
  event: CalendarEventWithRelations,
  baseRule: RecurrenceRule,
  splitOccurrenceStart: string,
): RecurrenceRule {
  if (!baseRule.count) return baseRule;
  const splitMs = Date.parse(splitOccurrenceStart);
  const headIntervals = expandBaseIntervals(event, {
    from: event.startsAt.toISOString(),
    to: splitOccurrenceStart,
  });
  const headCount = headIntervals.filter((p) => Date.parse(p.startsAt) < splitMs).length;
  const remaining = Math.max(1, baseRule.count - headCount);
  return { ...baseRule, count: remaining };
}

/** Проверяет право актёра редактировать встречу (организатор или `calendar.manage_all` для не-личной). */
export function canEditMeeting(
  event: Pick<CalendarEventWithRelations, 'organizerId' | 'visibility'>,
  actorId: string,
  canManageAll: boolean,
): boolean {
  return event.organizerId === actorId || (canManageAll && event.visibility !== 'private');
}

export {
  buildMeetingDetailDto,
  buildMeetingResourcesDto,
  buildMeetingSummaryDto,
} from './meeting-presenter.helper.js';
