import { randomUUID } from 'node:crypto';
import type {
  AuthUser,
  CreateMeetingBody,
  MeetingInterval,
  RecurrenceRule,
  ResourceAccessActor,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { Prisma } from '../../../generated/prisma/client.js';
import type { CalendarRemindersService } from '../reminders/calendar-reminders.service.js';
import type { LockedResourceRow } from '../resources/resources.repository.js';
import { computeTailRecurrenceRule } from './meeting-occurrence.helper.js';
import type { MeetingResourcesSyncService } from './meeting-resources-sync.service.js';
import { buildUpdatedAttendeeRows, persistSkippedResourcesTx } from './meeting-update.helpers.js';
import type { CalendarEventWithRelations, MeetingsRepository } from './meetings.repository.js';
import { expandBookingHorizon } from './meetings-write.helpers.js';

/**
 * Накладывает сохранённые исключения серии на список вхождений для бронирования ресурсов:
 * отбрасывает отменённые дни (`isCancelled`) и подставляет перенесённые интервалы (`overrideStartsAt/EndsAt`).
 */
export function applyExceptionsToBookingOccurrences(
  occurrences: ReadonlyArray<{ occurrenceStart: string; period: MeetingInterval }>,
  exceptions: CalendarEventWithRelations['exceptions'],
): Array<{ occurrenceStart: string; period: MeetingInterval }> {
  if (exceptions.length === 0) return [...occurrences];
  const byIso = new Map(exceptions.map((ex) => [ex.occurrenceStart.toISOString(), ex]));
  const result: Array<{ occurrenceStart: string; period: MeetingInterval }> = [];
  for (const occ of occurrences) {
    const ex = byIso.get(occ.occurrenceStart);
    if (ex?.isCancelled) continue;
    if (ex?.overrideStartsAt && ex?.overrideEndsAt) {
      result.push({
        occurrenceStart: occ.occurrenceStart,
        period: {
          startsAt: ex.overrideStartsAt.toISOString(),
          endsAt: ex.overrideEndsAt.toISOString(),
        },
      });
      continue;
    }
    result.push(occ);
  }
  return result;
}

/** Разбивает повторяющуюся серию на «голову» и новый «хвост» (`scope: 'following'`). */
export async function applyFollowingSplitTx(
  deps: {
    repo: MeetingsRepository;
    resourceSync: MeetingResourcesSyncService;
    reminders: CalendarRemindersService;
  },
  tx: TransactionClient,
  input: {
    user: AuthUser;
    actor: ResourceAccessActor;
    event: CalendarEventWithRelations;
    baseRule: RecurrenceRule;
    stamp: string;
    stampDate: Date;
    nextBody: CreateMeetingBody;
    nextAttendeeIds: string[];
    patchRecurrenceDefined: boolean;
    timeOrRuleChanged: boolean;
    conflictPolicy: 'fail' | 'skip';
    lockedMap: ReadonlyMap<string, LockedResourceRow>;
  },
): Promise<{ tailEventId: string; focusOcc: string | undefined }> {
  const { event, baseRule, stamp, stampDate, nextBody, timeOrRuleChanged } = input;
  const tailEventId = randomUUID();
  const headUntil = new Date(stampDate.getTime() - 1);
  const headRule: RecurrenceRule = {
    ...baseRule,
    until: headUntil.toISOString(),
    count: undefined,
  };
  await deps.repo.updateEvent(
    event.id,
    {
      recurrenceJson: headRule as unknown as Prisma.InputJsonValue,
      recurrenceUntil: headUntil,
    },
    tx,
  );
  await deps.resourceSync.releaseForEventTx(
    tx,
    event.id,
    (k) => Date.parse(k) >= stampDate.getTime(),
  );

  const tailRule = input.patchRecurrenceDefined
    ? nextBody.recurrence
    : computeTailRecurrenceRule(event, baseRule, stamp);
  const prevAttendeeMap = new Map(event.attendees.map((a) => [a.userId, a]));
  const nextSet = new Set([event.organizerId, ...input.nextAttendeeIds]);
  // Если кого-то удалили из участников при разбиении, хвост не наследует общий чат (защита от возврата исключённого).
  const attendeesShrank = event.attendees.some((a) => !nextSet.has(a.userId));
  const tailAttendees = buildUpdatedAttendeeRows(
    tailEventId,
    event.organizerId,
    input.nextAttendeeIds,
    prevAttendeeMap,
    timeOrRuleChanged,
  );
  await deps.repo.createEvent(
    {
      id: tailEventId,
      organizerId: event.organizerId,
      title: nextBody.title.trim(),
      description: nextBody.description,
      startsAt: new Date(nextBody.startsAt),
      endsAt: new Date(nextBody.endsAt),
      allDay: nextBody.allDay,
      timezone: event.timezone,
      recurrenceJson: tailRule ? (tailRule as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
      recurrenceUntil: tailRule?.until ? new Date(tailRule.until) : null,
      seriesRootId: attendeesShrank ? null : (event.seriesRootId ?? event.id),
      conversationId: attendeesShrank ? null : event.conversationId,
      isCompanyEvent: nextBody.isCompanyEvent,
      visibility: nextBody.visibility,
      reminderMinutes: nextBody.reminderMinutes,
      resourcesJson: nextBody.resources as unknown as Prisma.InputJsonValue,
    },
    tailAttendees,
    tx,
  );

  // Точка разбиения (`stampDate`) перезаписывается полями хвоста — её старое исключение удаляем всегда.
  const shiftedStart = Date.parse(nextBody.startsAt) !== stampDate.getTime();
  let keptExceptions: CalendarEventWithRelations['exceptions'] = [];
  if (timeOrRuleChanged || shiftedStart) {
    await deps.repo.deleteExceptions(event.id, tx, stampDate);
  } else {
    await deps.repo.deleteExceptionForOccurrence(event.id, stampDate, tx);
    await deps.repo.moveExceptionsToEvent(event.id, tailEventId, stampDate, tx);
    keptExceptions = event.exceptions.filter(
      (ex) => ex.occurrenceStart.getTime() > stampDate.getTime(),
    );
  }

  const rawTailOccs = expandBookingHorizon(
    nextBody.startsAt,
    nextBody.endsAt,
    tailRule,
    event.timezone,
  );
  const tailOccs =
    timeOrRuleChanged || shiftedStart
      ? rawTailOccs
      : applyExceptionsToBookingOccurrences(rawTailOccs, keptExceptions);

  const { skippedByOccurrence } = await deps.resourceSync.reserveForOccurrencesTx(tx, {
    user: input.user,
    actor: input.actor,
    eventId: tailEventId,
    organizerId: event.organizerId,
    title: nextBody.title,
    visibility: nextBody.visibility,
    repeating: Boolean(tailRule),
    occurrences: tailOccs,
    resources: nextBody.resources,
    conflictPolicy: input.conflictPolicy,
    lockedMap: input.lockedMap,
  });
  await persistSkippedResourcesTx(deps.repo, tx, tailEventId, skippedByOccurrence);
  await deps.reminders.syncForEventTx(tx, event.id);
  await deps.reminders.syncForEventTx(tx, tailEventId);

  const candidateFocus = timeOrRuleChanged || !tailRule ? nextBody.startsAt : stamp;
  const focusOcc = rawTailOccs.some((o) => o.occurrenceStart === candidateFocus)
    ? candidateFocus
    : rawTailOccs[0]?.occurrenceStart;
  return { tailEventId, focusOcc };
}
