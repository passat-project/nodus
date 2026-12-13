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
import type { ResolvedOccurrence } from './meeting-occurrence.helper.js';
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

/** Склеивает текущее состояние вхождения с `patch` и валидирует итоговое тело встречи. */
export function parseMergedMeetingBody(
  current: ResolvedOccurrence,
  organizerId: string,
  patch: Omit<UpdateMeetingBody, 'occurrenceStart' | 'scope' | 'conflictPolicy'>,
  single: boolean,
): CreateMeetingBody {
  const parsed = createMeetingBodySchema.safeParse({
    title: current.title,
    description: current.description,
    startsAt: current.startsAt,
    endsAt: current.endsAt,
    allDay: current.allDay,
    recurrence: single ? null : current.recurrence,
    isCompanyEvent: current.isCompanyEvent,
    visibility: current.visibility,
    reminderMinutes: current.reminderMinutes,
    attendeeIds: current.attendees.filter((a) => a.userId !== organizerId).map((a) => a.userId),
    resources: current.resources,
    ...patch,
    ...(single ? { recurrence: null } : {}),
  });
  if (!parsed.success) {
    throw new DomainException(ErrorCode.VALIDATION_FAILED, ui.calendar.meetings.invalidForm);
  }
  return parsed.data;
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

/** Фиксирует пропущенные при `conflictPolicy: 'skip'` ресурсы в исключениях встречи. */
export async function persistSkippedResourcesTx(
  repo: MeetingsRepository,
  tx: TransactionClient,
  eventId: string,
  skippedByOccurrence: ReadonlyMap<string, string[]>,
): Promise<void> {
  for (const [occIso, resourceIds] of skippedByOccurrence) {
    if (resourceIds.length === 0) continue;
    const occDate = new Date(occIso);
    await repo.upsertException(
      eventId,
      occDate,
      { id: randomUUID(), eventId, occurrenceStart: occDate, skippedResourceIds: resourceIds },
      { skippedResourceIds: resourceIds },
      tx,
    );
  }
}

/** Публикует outbox-события после обновления встречи (`event_changed`, `invited`, `event_updated`). */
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
}
