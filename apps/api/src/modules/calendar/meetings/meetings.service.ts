import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  CALENDAR_EVENTS,
  DEFAULT_CALENDAR_TIMEZONE,
  ErrorCode,
  ui,
  type AuthUser,
  type CancelMeetingBody,
  type ConversationListItem,
  type CreateMeetingBody,
  type Meeting,
  type MeetingChatBody,
  type RecurrenceRule,
  type RespondMeetingBody,
} from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { MEETING_CHAT_PORT, type MeetingChatPort } from '../../chat/ports/meeting-chat.port.js';
import { CalendarAccessService, hasCalendarManageAll } from '../calendar-access.service.js';
import { CalendarRemindersService } from '../reminders/calendar-reminders.service.js';
import { ResourcesRepository } from '../resources/resources.repository.js';
import { openMeetingSeriesChat } from './meeting-chat.helper.js';
import { parseRecurrenceRule, resolveTargetOccurrence } from './meeting-occurrence.helper.js';
import { respondToMeeting } from './meeting-rsvp.helper.js';
import { MeetingResourcesSyncService } from './meeting-resources-sync.service.js';
import { MeetingsQueryService } from './meetings-query.service.js';
import { MeetingsRepository } from './meetings.repository.js';
import {
  assertCompanyEventAccess,
  expandBookingHorizon,
  hasNewUnlockedId,
  serializationRetryError,
} from './meetings-write.helpers.js';

/**
 * Сервис жизненного цикла встреч (#471): создание, отмена, RSVP-ответы и общий чат серии.
 * Редактирование (`PATCH`) вынесено в `MeetingUpdateService` (I5).
 */
@Injectable()
export class MeetingsService {
  constructor(
    private readonly repo: MeetingsRepository,
    private readonly query: MeetingsQueryService,
    private readonly resourceSync: MeetingResourcesSyncService,
    private readonly resourcesRepo: ResourcesRepository,
    private readonly access: CalendarAccessService,
    private readonly txRunner: TransactionRunner,
    private readonly events: EventBus,
    @Inject(USER_PROFILE_READER) private readonly users: UserProfileReader,
    private readonly reminders: CalendarRemindersService,
    @Optional() @Inject(MEETING_CHAT_PORT) private readonly meetingChat?: MeetingChatPort,
  ) {}

  /** Создаёт одиночную или повторяющуюся встречу с участниками, ресурсами и напоминаниями. */
  async create(user: AuthUser, body: CreateMeetingBody): Promise<Meeting> {
    assertCompanyEventAccess(user, body.isCompanyEvent);
    const actor = await this.access.resolveActor(user);
    const eventId = randomUUID();

    await this.txRunner.runRetryable(async (tx) => {
      await this.assertActiveUsers(tx, body.attendeeIds);
      const lockIds = await this.resourceSync.collectLockResourceIds(tx, null, body.resources);
      const lockedRows = await this.resourcesRepo.lockByIdsForUpdate(lockIds, tx);
      const lockedMap = new Map(lockedRows.map((r) => [r.id, r]));

      const attendeeIds = [...new Set(body.attendeeIds)].filter((id) => id !== user.id);
      const attendeeRows: Prisma.CalendarEventAttendeeCreateManyInput[] = [
        {
          eventId,
          userId: user.id,
          rsvpStatus: 'accepted',
          rsvpComment: null,
          respondedAt: new Date(),
        },
        ...attendeeIds.map((userId) => ({
          eventId,
          userId,
          rsvpStatus: 'pending',
          rsvpComment: null,
          respondedAt: null,
        })),
      ];

      await this.repo.createEvent(
        {
          id: eventId,
          organizerId: user.id,
          title: body.title.trim(),
          description: body.description,
          startsAt: new Date(body.startsAt),
          endsAt: new Date(body.endsAt),
          allDay: body.allDay,
          timezone: DEFAULT_CALENDAR_TIMEZONE,
          recurrenceJson: (body.recurrence ?? null) as unknown as Prisma.InputJsonValue,
          recurrenceUntil: body.recurrence?.until ? new Date(body.recurrence.until) : null,
          isCompanyEvent: body.isCompanyEvent,
          visibility: body.visibility,
          reminderMinutes: body.reminderMinutes,
          resourcesJson: body.resources as unknown as Prisma.InputJsonValue,
        },
        attendeeRows,
        tx,
      );

      const bookingOccurrences = expandBookingHorizon(body.startsAt, body.endsAt, body.recurrence);
      const { skippedByOccurrence } = await this.resourceSync.reserveForOccurrencesTx(tx, {
        user,
        actor,
        eventId,
        organizerId: user.id,
        title: body.title,
        visibility: body.visibility,
        repeating: Boolean(body.recurrence),
        occurrences: bookingOccurrences,
        resources: body.resources,
        conflictPolicy: body.conflictPolicy ?? 'fail',
        lockedMap,
      });
      for (const [occIso, resourceIds] of skippedByOccurrence) {
        if (resourceIds.length === 0) continue;
        const occDate = new Date(occIso);
        await this.repo.upsertException(
          eventId,
          occDate,
          { id: randomUUID(), eventId, occurrenceStart: occDate, skippedResourceIds: resourceIds },
          { skippedResourceIds: resourceIds },
          tx,
        );
      }
      await this.reminders.syncForEventTx(tx, eventId);

      await this.events.emit(
        tx,
        CALENDAR_EVENTS.EVENT_CHANGED,
        {
          eventId,
          change: 'created',
          isCompanyEvent: body.isCompanyEvent,
          audience: [user.id, ...attendeeIds],
        },
        { actorId: user.id, aggregateType: 'calendar_event', aggregateId: eventId },
      );
      if (attendeeIds.length > 0) {
        await this.events.emit(
          tx,
          CALENDAR_EVENTS.INVITED,
          {
            eventId,
            occurrenceStart: body.startsAt,
            title: body.title.trim(),
            visibility: body.visibility,
            startsAt: body.startsAt,
            recipientIds: attendeeIds,
            actorId: user.id,
          },
          { actorId: user.id, aggregateType: 'calendar_event', aggregateId: eventId },
        );
      }
    });

    return (await this.query.getById(user, eventId, body.startsAt)) as Meeting;
  }

  /** Отменяет встречу, одно вхождение или хвост серии с освобождением ресурсов и напоминаний. */
  async cancel(user: AuthUser, id: string, body: CancelMeetingBody): Promise<{ ok: true }> {
    const canManageAll = hasCalendarManageAll(user);
    const { scope, occurrenceStart: stamp, reason } = body;

    await this.txRunner.runRetryable(async (tx) => {
      const preEvent = await this.repo.findById(id, tx);
      if (!preEvent) {
        throw new DomainException(ErrorCode.CALENDAR_EVENT_NOT_FOUND, ui.calendar.meetings.missing);
      }
      const initialLockIds = await this.resourceSync.collectLockResourceIds(tx, id, []);
      await this.resourcesRepo.lockByIdsForUpdate(initialLockIds, tx);
      await this.repo.lockEventForUpdate(id, tx);
      const actualLockIds = await this.resourceSync.collectLockResourceIds(tx, id, []);
      if (hasNewUnlockedId(new Set(initialLockIds), actualLockIds)) {
        throw serializationRetryError();
      }

      const event = await this.repo.findById(id, tx);
      if (!event || (event.organizerId !== user.id && !canManageAll)) {
        throw new DomainException(ErrorCode.CALENDAR_EVENT_NOT_FOUND, ui.calendar.meetings.missing);
      }
      const current = resolveTargetOccurrence(event, stamp);
      if (!current) {
        throw new DomainException(ErrorCode.CALENDAR_EVENT_NOT_FOUND, ui.calendar.meetings.missing);
      }
      if (current.cancelledAt) {
        throw new DomainException(
          ErrorCode.CALENDAR_EVENT_CANCELLED,
          ui.calendar.meetings.cancelled,
        );
      }

      const rule = parseRecurrenceRule(event.recurrenceJson);
      const stampDate = new Date(stamp);
      const cancelAll =
        !rule ||
        scope === 'all' ||
        (scope === 'following' && stampDate.getTime() === event.startsAt.getTime());
      const now = new Date();

      await this.resourceSync.releaseForEventTx(
        tx,
        event.id,
        (key) =>
          cancelAll ||
          Date.parse(key) === stampDate.getTime() ||
          (scope === 'following' && Date.parse(key) > stampDate.getTime()),
      );

      if (cancelAll) {
        await this.repo.updateEvent(
          event.id,
          { cancelledAt: now, cancelledById: user.id, cancellationReason: reason ?? null },
          tx,
        );
        await this.reminders.cancelForEventTx(tx, event.id);
      } else if (scope === 'following' && rule) {
        const until = new Date(stampDate.getTime() - 1);
        const truncated: RecurrenceRule = { ...rule, until: until.toISOString(), count: undefined };
        await this.repo.updateEvent(
          event.id,
          { recurrenceJson: truncated as unknown as Prisma.InputJsonValue, recurrenceUntil: until },
          tx,
        );
        await this.repo.deleteExceptions(event.id, tx, stampDate);
        await this.reminders.cancelForEventTx(tx, event.id, { fromOccurrenceStart: stampDate });
      } else {
        await this.repo.upsertException(
          event.id,
          stampDate,
          {
            id: randomUUID(),
            eventId: event.id,
            occurrenceStart: stampDate,
            isCancelled: true,
            cancelledAt: now,
            cancellationReason: reason ?? null,
          },
          { isCancelled: true, cancelledAt: now, cancellationReason: reason ?? null },
          tx,
        );
        await this.reminders.cancelForEventTx(tx, event.id, { occurrenceStart: stampDate });
      }

      const audience = [...new Set([event.organizerId, ...current.attendees.map((a) => a.userId)])];
      const recipients = audience.filter((uid) => uid !== user.id);
      await this.events.emit(
        tx,
        CALENDAR_EVENTS.EVENT_CHANGED,
        { eventId: event.id, change: 'cancelled', isCompanyEvent: event.isCompanyEvent, audience },
        { actorId: user.id, aggregateType: 'calendar_event', aggregateId: event.id },
      );
      if (recipients.length > 0) {
        await this.events.emit(
          tx,
          CALENDAR_EVENTS.EVENT_CANCELLED,
          {
            eventId: event.id,
            occurrenceStart: stamp,
            title: current.title,
            visibility: current.visibility,
            startsAt: current.startsAt,
            recipientIds: recipients,
            actorId: user.id,
            reason: reason ?? null,
          },
          { actorId: user.id, aggregateType: 'calendar_event', aggregateId: event.id },
        );
      }
    });

    return { ok: true };
  }

  /** Фиксирует RSVP-ответ участника (`this | all`) с `FOR UPDATE` блокировкой исключения (Р2). */
  async respond(user: AuthUser, id: string, body: RespondMeetingBody): Promise<Meeting> {
    return respondToMeeting(
      {
        repo: this.repo,
        query: this.query,
        txRunner: this.txRunner,
        events: this.events,
        reminders: this.reminders,
      },
      user,
      id,
      body,
    );
  }

  /** «Обсудить в чате» (`POST /calendar/events/:id/chat`): find-or-create общего группового чата серии. */
  async openChat(user: AuthUser, id: string, body: MeetingChatBody): Promise<ConversationListItem> {
    return openMeetingSeriesChat(
      { repo: this.repo, txRunner: this.txRunner, meetingChat: this.meetingChat },
      user,
      id,
      body,
    );
  }

  /** Проверяет, что все приглашённые сотрудники активны. */
  private async assertActiveUsers(
    tx: TransactionClient,
    attendeeIds: readonly string[],
  ): Promise<void> {
    const unique = [...new Set(attendeeIds)];
    if (unique.length === 0) return;
    const active = new Set(await this.users.filterActiveUserIds(unique, tx));
    if (unique.some((uid) => !active.has(uid))) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Указан неактивный или несуществующий сотрудник',
      );
    }
  }
}
