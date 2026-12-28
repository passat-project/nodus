import { randomUUID } from 'node:crypto';
import type {
  AuthUser,
  CreateMeetingBody,
  RecurrenceRule,
  ResourceAccessActor,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { Prisma } from '../../../generated/prisma/client.js';
import type { CalendarRemindersService } from '../reminders/calendar-reminders.service.js';
import type { LockedResourceRow } from '../resources/resources.repository.js';
import { computeTailRecurrenceRule, parseMeetingResources } from './meeting-occurrence.helper.js';
import { applyExceptionsToBookingOccurrences } from './meeting-resources-linked.helper.js';
import type { MeetingResourcesSyncService } from './meeting-resources-sync.service.js';
import {
  carriedSkippedExceptionForTail,
  mergeCarriedSkippedResources,
} from './meeting-update-split.helper.js';
import {
  buildUpdatedAttendeeRows,
  persistSkippedResourcesTx,
  sameMeetingResources,
} from './meeting-update.helpers.js';
import type { CalendarEventWithRelations, MeetingsRepository } from './meetings.repository.js';
import { expandBookingHorizon } from './meetings-write.helpers.js';

export { applyExceptionsToBookingOccurrences };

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

  // Точка разбиения (`stampDate`) перезаписывается полями хвоста — её старое исключение удаляем,
  // но ранее пропущенные на этом вхождении ресурсы переносим в хвост (иначе повторный резерв даст 409).
  const shiftedStart = Date.parse(nextBody.startsAt) !== stampDate.getTime();
  const carriedStampSkipped =
    !timeOrRuleChanged && !shiftedStart
      ? carriedSkippedExceptionForTail(event, stampDate, tailEventId)
      : null;
  let keptExceptions: CalendarEventWithRelations['exceptions'] = [];
  if (timeOrRuleChanged || shiftedStart) {
    await deps.repo.deleteExceptions(event.id, tx, stampDate);
  } else {
    await deps.repo.deleteExceptionForOccurrence(event.id, stampDate, tx);
    await deps.repo.moveExceptionsToEvent(event.id, tailEventId, stampDate, tx);
    keptExceptions = event.exceptions.filter(
      (ex) => ex.occurrenceStart.getTime() > stampDate.getTime(),
    );
    if (carriedStampSkipped) keptExceptions = [...keptExceptions, carriedStampSkipped];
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
      : applyExceptionsToBookingOccurrences(rawTailOccs, keptExceptions, {
          title: nextBody.title,
          visibility: nextBody.visibility,
          resources: nextBody.resources,
        });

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
  mergeCarriedSkippedResources(skippedByOccurrence, stampDate.toISOString(), carriedStampSkipped);
  await persistSkippedResourcesTx(deps.repo, tx, tailEventId, skippedByOccurrence, keptExceptions);
  await deps.reminders.syncForEventTx(tx, event.id);
  await deps.reminders.syncForEventTx(tx, tailEventId);

  const candidateFocus = timeOrRuleChanged || !tailRule ? nextBody.startsAt : stamp;
  const focusOcc = rawTailOccs.some((o) => o.occurrenceStart === candidateFocus)
    ? candidateFocus
    : rawTailOccs[0]?.occurrenceStart;
  return { tailEventId, focusOcc };
}

/** Обновляет мастер-событие (`scope: 'all'` или одиночную встречу), сохраняя исключения и отвязывая чат при сужении состава. */
export async function applyMasterOrSingleUpdateTx(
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
    currentStartsAt: string;
    patchStartsAtDefined: boolean;
    patchEndsAtDefined: boolean;
    nextBody: CreateMeetingBody;
    nextAttendeeIds: string[];
    timeOrRuleChanged: boolean;
    conflictPolicy: 'fail' | 'skip';
    lockedMap: ReadonlyMap<string, LockedResourceRow>;
    initialFocusOcc: string | undefined;
  },
): Promise<string | undefined> {
  const { event, nextBody, timeOrRuleChanged } = input;
  const deltaMs = input.patchStartsAtDefined
    ? Date.parse(nextBody.startsAt) - Date.parse(input.currentStartsAt)
    : 0;
  const newMasterStart = new Date(event.startsAt.getTime() + deltaMs);
  const newMasterEnd =
    input.patchStartsAtDefined || input.patchEndsAtDefined
      ? new Date(
          newMasterStart.getTime() + (Date.parse(nextBody.endsAt) - Date.parse(nextBody.startsAt)),
        )
      : event.endsAt;
  const prevMasterResources = parseMeetingResources(event.resourcesJson);
  const needResyncResources =
    timeOrRuleChanged ||
    nextBody.visibility !== event.visibility ||
    nextBody.title.trim() !== event.title.trim() ||
    !sameMeetingResources(nextBody.resources, prevMasterResources);
  const nextAttendeeSet = new Set([event.organizerId, ...input.nextAttendeeIds]);
  const attendeesShrank = event.attendees.some((a) => !nextAttendeeSet.has(a.userId));
  if (needResyncResources) {
    await deps.resourceSync.releaseForEventTx(tx, event.id, () => true);
  }
  if (
    attendeesShrank &&
    event.seriesRootId === null &&
    typeof deps.repo.detachSeriesChildren === 'function'
  ) {
    await deps.repo.detachSeriesChildren(event.id, tx);
  }
  await deps.repo.updateEvent(
    event.id,
    {
      title: nextBody.title.trim(),
      description: nextBody.description,
      startsAt: newMasterStart,
      endsAt: newMasterEnd,
      allDay: nextBody.allDay,
      recurrenceJson: nextBody.recurrence
        ? (nextBody.recurrence as unknown as Prisma.InputJsonValue)
        : Prisma.DbNull,
      recurrenceUntil: nextBody.recurrence?.until ? new Date(nextBody.recurrence.until) : null,
      ...(attendeesShrank ? { conversationId: null, seriesRootId: null } : {}),
      isCompanyEvent: nextBody.isCompanyEvent,
      visibility: nextBody.visibility,
      reminderMinutes: nextBody.reminderMinutes,
      resourcesJson: nextBody.resources as unknown as Prisma.InputJsonValue,
    },
    tx,
  );
  const prevAttendeeMap = new Map(event.attendees.map((a) => [a.userId, a]));
  await deps.repo.replaceAttendees(
    event.id,
    buildUpdatedAttendeeRows(
      event.id,
      event.organizerId,
      input.nextAttendeeIds,
      prevAttendeeMap,
      timeOrRuleChanged,
    ),
    tx,
  );
  let focusOcc = input.initialFocusOcc;
  if (timeOrRuleChanged) {
    await deps.repo.deleteExceptions(event.id, tx);
    focusOcc = nextBody.recurrence ? nextBody.startsAt : newMasterStart.toISOString();
  } else if (!nextBody.recurrence) {
    focusOcc = newMasterStart.toISOString();
  }
  if (needResyncResources) {
    const rawAllOccs = expandBookingHorizon(
      newMasterStart.toISOString(),
      newMasterEnd.toISOString(),
      nextBody.recurrence,
      event.timezone,
    );
    const allOccs = timeOrRuleChanged
      ? rawAllOccs
      : applyExceptionsToBookingOccurrences(rawAllOccs, event.exceptions, {
          title: nextBody.title,
          visibility: nextBody.visibility,
          resources: nextBody.resources,
        });
    if (focusOcc && !rawAllOccs.some((o) => o.occurrenceStart === focusOcc)) {
      focusOcc = rawAllOccs[0]?.occurrenceStart;
    }
    const { skippedByOccurrence } = await deps.resourceSync.reserveForOccurrencesTx(tx, {
      user: input.user,
      actor: input.actor,
      eventId: event.id,
      organizerId: event.organizerId,
      title: nextBody.title,
      visibility: nextBody.visibility,
      repeating: Boolean(nextBody.recurrence),
      occurrences: allOccs,
      resources: nextBody.resources,
      conflictPolicy: input.conflictPolicy,
      lockedMap: input.lockedMap,
    });
    await persistSkippedResourcesTx(
      deps.repo,
      tx,
      event.id,
      skippedByOccurrence,
      timeOrRuleChanged ? [] : event.exceptions,
    );
  }
  await deps.reminders.syncForEventTx(tx, event.id);
  return focusOcc;
}
