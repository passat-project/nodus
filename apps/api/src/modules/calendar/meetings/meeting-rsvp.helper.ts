import { randomUUID } from 'node:crypto';
import {
  CALENDAR_EVENTS,
  ErrorCode,
  ui,
  type AuthUser,
  type Meeting,
  type RespondMeetingBody,
} from '@nodus/contracts';

import type { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import type { CalendarRemindersService } from '../reminders/calendar-reminders.service.js';
import {
  parseOverrideRsvp,
  parseRecurrenceRule,
  resolveTargetOccurrence,
  type OverrideRsvpRecord,
} from './meeting-occurrence.helper.js';
import type { MeetingsQueryService } from './meetings-query.service.js';
import type { MeetingsRepository } from './meetings.repository.js';

/**
 * Фиксирует RSVP-ответ участника (`this | all`) под `FOR UPDATE` на событии и исключении (Р2):
 * - проверяет права доступа строго ДО проверки `cancelledAt` (защита от 409-оракула);
 * - для `scope: 'all'` требует участия в мастер-серии (запрет самодобавления разового гостя);
 * - точечно пересобирает напоминания только для ответившего участника.
 */
export async function respondToMeeting(
  deps: {
    repo: MeetingsRepository;
    query: MeetingsQueryService;
    txRunner: TransactionRunner;
    events: EventBus;
    reminders: CalendarRemindersService;
  },
  user: AuthUser,
  id: string,
  body: RespondMeetingBody,
): Promise<Meeting> {
  const { occurrenceStart: stamp, scope, status, comment } = body;
  const normalizedComment = status === 'declined' ? comment?.trim() || null : null;

  await deps.txRunner.runRetryable(async (tx) => {
    await deps.repo.lockEventForUpdate(id, tx);
    const event = await deps.repo.findById(id, tx);
    if (!event) {
      throw new DomainException(ErrorCode.CALENDAR_EVENT_NOT_FOUND, ui.calendar.meetings.missing);
    }
    const current = resolveTargetOccurrence(event, stamp);
    if (!current) {
      throw new DomainException(ErrorCode.CALENDAR_EVENT_NOT_FOUND, ui.calendar.meetings.missing);
    }

    const isSingleOccurrence = Boolean(
      parseRecurrenceRule(event.recurrenceJson) && scope === 'this',
    );
    const isInvitedToOccurrence = current.attendees.some((a) => a.userId === user.id);
    const isInvitedToMaster = event.attendees.some((a) => a.userId === user.id);
    const allowed = isSingleOccurrence
      ? current.isCompanyEvent || isInvitedToOccurrence
      : event.isCompanyEvent || isInvitedToMaster;

    if (user.id === event.organizerId || !allowed) {
      throw new DomainException(ErrorCode.CALENDAR_EVENT_NOT_FOUND, ui.calendar.meetings.missing);
    }
    if (current.cancelledAt) {
      throw new DomainException(ErrorCode.CALENDAR_EVENT_CANCELLED, ui.calendar.meetings.cancelled);
    }

    const now = new Date();
    const stampDate = new Date(stamp);

    if (isSingleOccurrence) {
      const lockedEx = await deps.repo.lockExceptionForRsvp(event.id, stampDate, randomUUID(), tx);
      const map: Record<string, OverrideRsvpRecord> = {
        ...parseOverrideRsvp(lockedEx.override_rsvp_json),
      };
      map[user.id] = { status, comment: normalizedComment, respondedAt: now.toISOString() };
      await deps.repo.updateExceptionRsvpJson(
        lockedEx.id,
        map as unknown as Prisma.InputJsonValue,
        tx,
      );
    } else {
      await deps.repo.upsertAttendee(
        event.id,
        user.id,
        { rsvpStatus: status, rsvpComment: normalizedComment, respondedAt: now },
        tx,
      );
      await deps.repo.clearUserRsvpFromExceptions(event.id, user.id, tx);
    }

    await deps.reminders.syncForEventTx(tx, event.id, now, user.id);

    // Для события компании RSVP не рассылается всем 170 сотрудникам — только организатору и ответившему.
    const audience = event.isCompanyEvent
      ? [...new Set([event.organizerId, user.id])]
      : [...new Set([event.organizerId, user.id, ...current.attendees.map((a) => a.userId)])];
    await deps.events.emit(
      tx,
      CALENDAR_EVENTS.EVENT_CHANGED,
      { eventId: event.id, change: 'rsvp', isCompanyEvent: event.isCompanyEvent, audience },
      { actorId: user.id, aggregateType: 'calendar_event', aggregateId: event.id },
    );
    await deps.events.emit(
      tx,
      CALENDAR_EVENTS.RSVP_CHANGED,
      {
        eventId: event.id,
        occurrenceStart: stamp,
        title: current.title,
        visibility: current.visibility,
        startsAt: current.startsAt,
        recipientIds: [event.organizerId],
        actorId: user.id,
        rsvpStatus: status,
        reason: normalizedComment,
      },
      { actorId: user.id, aggregateType: 'calendar_event', aggregateId: event.id },
    );
  });

  return (await deps.query.getById(user, id, stamp)) as Meeting;
}
