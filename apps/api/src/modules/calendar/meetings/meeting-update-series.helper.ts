import { randomUUID } from 'node:crypto';
import type {
  AuthUser,
  CreateMeetingBody,
  RecurrenceRule,
  ResourceAccessActor,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import type { CalendarRemindersService } from '../reminders/calendar-reminders.service.js';
import type { LockedResourceRow } from '../resources/resources.repository.js';
import { computeTailRecurrenceRule } from './meeting-occurrence.helper.js';
import type { MeetingResourcesSyncService } from './meeting-resources-sync.service.js';
import { buildUpdatedAttendeeRows, persistSkippedResourcesTx } from './meeting-update.helpers.js';
import type { CalendarEventWithRelations, MeetingsRepository } from './meetings.repository.js';
import { expandBookingHorizon } from './meetings-write.helpers.js';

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
): Promise<{ tailEventId: string; focusOcc: string }> {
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
      recurrenceJson: (tailRule ?? null) as unknown as Prisma.InputJsonValue,
      recurrenceUntil: tailRule?.until ? new Date(tailRule.until) : null,
      seriesRootId: event.seriesRootId ?? event.id,
      conversationId: event.conversationId,
      isCompanyEvent: nextBody.isCompanyEvent,
      visibility: nextBody.visibility,
      reminderMinutes: nextBody.reminderMinutes,
      resourcesJson: nextBody.resources as unknown as Prisma.InputJsonValue,
    },
    tailAttendees,
    tx,
  );
  let focusOcc = stamp;
  if (timeOrRuleChanged) {
    await deps.repo.deleteExceptions(event.id, tx, stampDate);
    focusOcc = nextBody.startsAt;
  } else {
    await deps.repo.moveExceptionsToEvent(event.id, tailEventId, stampDate, tx);
  }
  const tailOccs = expandBookingHorizon(
    nextBody.startsAt,
    nextBody.endsAt,
    tailRule,
    event.timezone,
  );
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
  if (!tailRule) focusOcc = nextBody.startsAt;
  return { tailEventId, focusOcc };
}
