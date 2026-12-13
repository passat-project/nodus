import { randomUUID } from 'node:crypto';
import { expandRecurrence, recurrenceRuleSchema, type RecurrenceRule } from '@nodus/contracts';

import type { Prisma } from '../../../generated/prisma/client.js';
import type { CalendarRemindersRepository } from './calendar-reminders.repository.js';

/** Горизонт материализации напоминаний повторяющихся встреч (35 дней вперёд, #471 Р6). */
export const REMINDER_HORIZON_DAYS = 35;

/** Встреча с участниками и исключениями, загруженная репозиторием напоминаний. */
export type ReminderEventWithDetails = Awaited<
  ReturnType<CalendarRemindersRepository['findEventsWithDetails']>
>[number];

/** Ключ идемпотентности строки напоминания (`kind:entityId:occIso:userId:offsetMinutes`). */
export function buildReminderIdempotencyKey(
  kind: 'meeting_reminder' | 'booking_return_due',
  entityId: string,
  occurrenceStartIso: string,
  userId: string,
  offsetMinutes: number,
): string {
  return `${kind}:${entityId}:${occurrenceStartIso}:${userId}:${offsetMinutes}`;
}

/** Разбирает `override_rsvp_json` исключения серии. */
export function parseReminderOverrideRsvp(
  raw: unknown,
): Record<string, { status?: string; comment?: string | null }> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return raw as Record<string, { status?: string; comment?: string | null }>;
}

/** Разбирает правило повторения из JSON-колонки `calendar_events.recurrence_json`. */
function parseRule(raw: unknown): RecurrenceRule | null {
  if (!raw || typeof raw !== 'object') return null;
  const parsed = recurrenceRuleSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** Собирает строки `calendar_reminders` для всех вхождений встречи в горизонте `REMINDER_HORIZON_DAYS`. */
export function buildEventReminderRows(
  event: ReminderEventWithDetails,
  now: Date,
  activeUsers: ReadonlySet<string> | null,
): Prisma.CalendarReminderCreateManyInput[] {
  if (event.cancelledAt) return [];
  const horizonEnd = new Date(now.getTime() + REMINDER_HORIZON_DAYS * 86_400_000);
  const rule = parseRule(event.recurrenceJson);
  const durationMinutes = Math.max(
    1,
    Math.round((event.endsAt.getTime() - event.startsAt.getTime()) / 60_000),
  );
  const baseOccurrences = rule
    ? expandRecurrence({
        startsAt: event.startsAt.toISOString(),
        durationMinutes,
        rule,
        timezone: event.timezone,
        window: { from: now.toISOString(), to: horizonEnd.toISOString() },
      }).occurrences
    : [{ startsAt: event.startsAt.toISOString(), endsAt: event.endsAt.toISOString() }];

  const exceptionsByIso = new Map(
    event.exceptions.map((ex) => [ex.occurrenceStart.toISOString(), ex]),
  );
  const seenOcc = new Set(baseOccurrences.map((o) => o.startsAt));
  // Вхождения, перенесённые в горизонт извне окна, тоже получают напоминания.
  for (const ex of event.exceptions) {
    const iso = ex.occurrenceStart.toISOString();
    if (
      !seenOcc.has(iso) &&
      !ex.isCancelled &&
      ex.overrideStartsAt &&
      ex.overrideStartsAt.getTime() >= now.getTime() &&
      ex.overrideStartsAt.getTime() <= horizonEnd.getTime()
    ) {
      baseOccurrences.push({
        startsAt: iso,
        endsAt: (ex.overrideEndsAt ?? event.endsAt).toISOString(),
      });
    }
  }

  const baseAttendeeMap = new Map(event.attendees.map((a) => [a.userId, a.rsvpStatus]));
  const rows: Prisma.CalendarReminderCreateManyInput[] = [];
  for (const occ of baseOccurrences) {
    const ex = exceptionsByIso.get(occ.startsAt);
    if (ex?.isCancelled) continue;
    const effectiveStart = ex?.overrideStartsAt ?? new Date(occ.startsAt);
    const reminderMinutes = ex?.overrideRemindersSet
      ? ex.overrideReminderMinutes
      : event.reminderMinutes;
    if (reminderMinutes.length === 0) continue;

    const overrideRsvp = parseReminderOverrideRsvp(ex?.overrideRsvpJson);
    const participantIds = new Set<string>([event.organizerId]);
    if (ex?.overrideAttendeesSet) {
      for (const uid of ex.overrideAttendeeIds) participantIds.add(uid);
    } else {
      for (const a of event.attendees) participantIds.add(a.userId);
    }
    if (ex?.overrideIsCompanyEvent ?? event.isCompanyEvent) {
      for (const uid of Object.keys(overrideRsvp)) participantIds.add(uid);
    }

    for (const userId of participantIds) {
      if (activeUsers && !activeUsers.has(userId)) continue;
      const rsvp =
        userId === event.organizerId
          ? 'accepted'
          : (overrideRsvp[userId]?.status ?? baseAttendeeMap.get(userId) ?? 'pending');
      if (rsvp === 'declined') continue;
      for (const minutes of reminderMinutes) {
        const dueAt = new Date(effectiveStart.getTime() - minutes * 60_000);
        if (dueAt.getTime() <= now.getTime()) continue;
        rows.push({
          id: randomUUID(),
          kind: 'meeting_reminder',
          entityId: event.id,
          occurrenceStart: new Date(occ.startsAt),
          userId,
          dueAt,
          status: 'pending',
          idempotencyKey: buildReminderIdempotencyKey(
            'meeting_reminder',
            event.id,
            occ.startsAt,
            userId,
            minutes,
          ),
        });
      }
    }
  }
  return rows;
}
