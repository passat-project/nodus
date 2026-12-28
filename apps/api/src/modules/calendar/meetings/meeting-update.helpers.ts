import { randomUUID } from 'node:crypto';
import {
  CALENDAR_EVENTS,
  ErrorCode,
  createMeetingBodySchema,
  ui,
  type CreateMeetingBody,
  type UpdateMeetingBody,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { meetingResourceInputKey } from './meeting-resources-linked.helper.js';
import {
  parseMeetingResources,
  parseRecurrenceRule,
  type ResolvedOccurrence,
} from './meeting-occurrence.helper.js';
import type { CalendarEventWithRelations, MeetingsRepository } from './meetings.repository.js';

/** Проверяет, затрагивает ли правка серии приватную мастер-запись или приватные исключения. */
export function hasPrivateVisibilityInScope(
  event: CalendarEventWithRelations,
  scope: 'this' | 'following' | 'all',
  stampDate: Date,
  single: boolean,
): boolean {
  if (single) return false;
  if (event.visibility === 'private') return true;
  return event.exceptions.some(
    (ex) =>
      ex.overrideVisibility === 'private' &&
      (scope === 'all' || ex.occurrenceStart.getTime() >= stampDate.getTime()),
  );
}

/** Склеивает базовое состояние (мастер-событие для `all`/`following`, вхождение для `this`) с `patch`. */
export function parseMergedMeetingBody(
  current: ResolvedOccurrence,
  organizerId: string,
  patch: Omit<UpdateMeetingBody, 'occurrenceStart' | 'scope' | 'conflictPolicy'>,
  single: boolean,
  masterEvent?: CalendarEventWithRelations,
): CreateMeetingBody {
  const useMaster = !single && Boolean(masterEvent);
  const baseTitle = useMaster ? masterEvent!.title : current.title;
  const baseDescription = useMaster ? masterEvent!.description : current.description;
  const baseAllDay = useMaster ? masterEvent!.allDay : current.allDay;
  const baseRecurrence = single
    ? null
    : useMaster
      ? parseRecurrenceRule(masterEvent!.recurrenceJson)
      : current.recurrence;
  const baseIsCompany = useMaster ? masterEvent!.isCompanyEvent : current.isCompanyEvent;
  const baseVisibility = (useMaster ? masterEvent!.visibility : current.visibility) as
    'default' | 'private';
  const baseReminders = useMaster ? masterEvent!.reminderMinutes : current.reminderMinutes;
  const baseResources = useMaster
    ? parseMeetingResources(masterEvent!.resourcesJson)
    : current.resources;
  const baseAttendees = (useMaster ? masterEvent!.attendees : current.attendees)
    .filter((a) => a.userId !== organizerId)
    .map((a) => a.userId);
  const preserveCompanyRsvp =
    (patch.isCompanyEvent ?? baseIsCompany) === true && patch.attendeeIds === undefined;

  const parsed = createMeetingBodySchema.safeParse({
    title: baseTitle,
    description: baseDescription,
    startsAt: current.startsAt,
    endsAt: current.endsAt,
    allDay: baseAllDay,
    recurrence: baseRecurrence,
    isCompanyEvent: baseIsCompany,
    visibility: baseVisibility,
    reminderMinutes: baseReminders,
    attendeeIds: preserveCompanyRsvp ? [] : baseAttendees,
    resources: baseResources,
    ...patch,
    ...(single ? { recurrence: null } : {}),
  });
  if (!parsed.success) {
    throw new DomainException(ErrorCode.VALIDATION_FAILED, ui.calendar.meetings.invalidForm);
  }
  return preserveCompanyRsvp ? { ...parsed.data, attendeeIds: baseAttendees } : parsed.data;
}

/** Сравнивает два набора ресурсов встречи по составу (порядок не важен). */
export function sameMeetingResources(
  a: readonly CreateMeetingBody['resources'][number][],
  b: readonly CreateMeetingBody['resources'][number][],
): boolean {
  if (a.length !== b.length) return false;
  const keys = (list: readonly CreateMeetingBody['resources'][number][]) =>
    list.map(meetingResourceInputKey).sort();
  const keysA = keys(a);
  const keysB = keys(b);
  return keysA.every((key, index) => key === keysB[index]);
}

/** Формирует поля исключения одиночного вхождения (`scope: 'this'`) для upsert. */
export function buildSingleOccurrenceOverride(input: {
  nextBody: CreateMeetingBody;
  nextAttendeeIds: string[];
  skippedResourceIds: string[];
  timeOrRuleChanged: boolean;
  prevOverrideRsvpJson: unknown;
}) {
  const { nextBody } = input;
  return {
    overrideTitle: nextBody.title.trim(),
    overrideDescription: nextBody.description,
    overrideDescriptionSet: true,
    overrideAllDay: nextBody.allDay,
    overrideStartsAt: new Date(nextBody.startsAt),
    overrideEndsAt: new Date(nextBody.endsAt),
    overrideVisibility: nextBody.visibility,
    overrideIsCompanyEvent: nextBody.isCompanyEvent,
    overrideReminderMinutes: nextBody.reminderMinutes,
    overrideRemindersSet: true,
    overrideAttendeeIds: input.nextAttendeeIds,
    overrideAttendeesSet: true,
    overrideResourcesJson: nextBody.resources as unknown as Prisma.InputJsonValue,
    skippedResourceIds: input.skippedResourceIds,
    detachedResourceIds: [],
    overrideRsvpJson: (input.timeOrRuleChanged
      ? {}
      : (input.prevOverrideRsvpJson ?? {})) as Prisma.InputJsonValue,
  };
}

/** Формирует строки участников со сбросом или сохранением RSVP. */
export function buildUpdatedAttendeeRows(
  eventId: string,
  organizerId: string,
  attendeeIds: readonly string[],
  prevMap: ReadonlyMap<
    string,
    { rsvpStatus: string; rsvpComment: string | null; respondedAt: Date | null }
  >,
  resetRsvp: boolean,
): Prisma.CalendarEventAttendeeCreateManyInput[] {
  return [
    {
      eventId,
      userId: organizerId,
      rsvpStatus: 'accepted',
      rsvpComment: null,
      respondedAt: new Date(),
    },
    ...attendeeIds.map((uid) => {
      const prev = prevMap.get(uid);
      return {
        eventId,
        userId: uid,
        rsvpStatus: resetRsvp ? 'pending' : (prev?.rsvpStatus ?? 'pending'),
        rsvpComment: resetRsvp ? null : (prev?.rsvpComment ?? null),
        respondedAt: resetRsvp ? null : (prev?.respondedAt ?? null),
      };
    }),
  ];
}

/** Проверяет активность новых приглашённых сотрудников (существующие участники допускаются). */
export async function assertValidNewAttendees(
  users: UserProfileReader,
  tx: TransactionClient,
  attendeeIds: readonly string[],
  alreadyPresent: ReadonlySet<string>,
): Promise<void> {
  const toCheck = [...new Set(attendeeIds)].filter((uid) => !alreadyPresent.has(uid));
  if (toCheck.length === 0) return;
  const active = new Set(await users.filterActiveUserIds(toCheck, tx));
  if (toCheck.some((uid) => !active.has(uid))) {
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      'Указан неактивный или несуществующий сотрудник',
    );
  }
}

/** Делит ресурсы вхождения на бронируемые и ранее пропущенные (их не резервируем повторно). */
export function splitSkippedResources<T extends { resourceId: string }>(
  resources: readonly T[],
  skipped: ReadonlySet<string>,
): { toReserve: T[]; preservedSkippedIds: string[] } {
  const toReserve: T[] = [];
  const preservedSkippedIds: string[] = [];
  for (const resource of resources) {
    if (skipped.has(resource.resourceId)) preservedSkippedIds.push(resource.resourceId);
    else toReserve.push(resource);
  }
  return { toReserve, preservedSkippedIds };
}

/** Фиксирует пропущенные при `conflictPolicy: 'skip'` ресурсы в исключениях встречи. */
export async function persistSkippedResourcesTx(
  repo: MeetingsRepository,
  tx: TransactionClient,
  eventId: string,
  skippedByOccurrence: ReadonlyMap<string, string[]>,
  existingExceptions: ReadonlyArray<{
    occurrenceStart: Date;
    skippedResourceIds: readonly string[];
  }> = [],
): Promise<void> {
  const existingByOccurrence = new Map(
    existingExceptions.map((ex) => [ex.occurrenceStart.toISOString(), ex.skippedResourceIds]),
  );
  for (const [occIso, resourceIds] of skippedByOccurrence) {
    if (resourceIds.length === 0) continue;
    // При точечной пересборке сохраняем ранее пропущенные ресурсы этого вхождения.
    const merged = [...new Set([...(existingByOccurrence.get(occIso) ?? []), ...resourceIds])];
    const occDate = new Date(occIso);
    await repo.upsertException(
      eventId,
      occDate,
      { id: randomUUID(), eventId, occurrenceStart: occDate, skippedResourceIds: merged },
      { skippedResourceIds: merged },
      tx,
    );
  }
}

/** Публикует outbox-события после обновления встречи (`event_changed`, `invited`, `event_updated`, `access_revoked`). */
export async function emitMeetingUpdatedEventsTx(
  events: EventBus,
  tx: TransactionClient,
  input: {
    actorId: string;
    resultEventId: string;
    focusOcc: string;
    title: string;
    visibility: 'default' | 'private';
    startsAt: string;
    isCompanyEvent: boolean;
    wasCompanyEvent: boolean;
    fullAudience: string[];
    newlyInvited: string[];
    existingRecipients: string[];
    accessRevoked?: { eventId: string; removedUserIds: string[]; retainUserIds?: string[] };
  },
): Promise<void> {
  const meta = {
    actorId: input.actorId,
    aggregateType: 'calendar_event',
    aggregateId: input.resultEventId,
  };
  await events.emit(
    tx,
    CALENDAR_EVENTS.EVENT_CHANGED,
    {
      eventId: input.resultEventId,
      change: 'updated',
      isCompanyEvent: input.isCompanyEvent,
      wasCompanyEvent: input.wasCompanyEvent,
      audience: input.fullAudience,
    },
    meta,
  );
  if (input.newlyInvited.length > 0) {
    await events.emit(
      tx,
      CALENDAR_EVENTS.INVITED,
      {
        eventId: input.resultEventId,
        occurrenceStart: input.focusOcc,
        title: input.title,
        visibility: input.visibility,
        startsAt: input.startsAt,
        recipientIds: input.newlyInvited,
        actorId: input.actorId,
      },
      meta,
    );
  }
  if (input.existingRecipients.length > 0) {
    await events.emit(
      tx,
      CALENDAR_EVENTS.EVENT_UPDATED,
      {
        eventId: input.resultEventId,
        occurrenceStart: input.focusOcc,
        title: input.title,
        visibility: input.visibility,
        startsAt: input.startsAt,
        recipientIds: input.existingRecipients,
        actorId: input.actorId,
      },
      meta,
    );
  }
  if (input.accessRevoked) {
    await events.emit(
      tx,
      CALENDAR_EVENTS.ACCESS_REVOKED,
      {
        eventId: input.accessRevoked.eventId,
        removedUserIds: input.accessRevoked.removedUserIds,
        ...(input.accessRevoked.retainUserIds
          ? { retainUserIds: input.accessRevoked.retainUserIds }
          : {}),
        actorId: input.actorId,
      },
      {
        actorId: input.actorId,
        aggregateType: 'calendar_event',
        aggregateId: input.accessRevoked.eventId,
      },
    );
  }
}
