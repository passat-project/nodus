import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  ErrorCode,
  ui,
  type AuthUser,
  type Meeting,
  type RecurrenceRule,
  type UpdateMeetingBody,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { CalendarAccessService, hasCalendarManageAll } from '../calendar-access.service.js';
import { CalendarRemindersService } from '../reminders/calendar-reminders.service.js';
import { ResourcesRepository } from '../resources/resources.repository.js';
import {
  canEditMeeting,
  computeTailRecurrenceRule,
  parseMeetingResources,
  parseRecurrenceRule,
  resolveTargetOccurrence,
} from './meeting-occurrence.helper.js';
import {
  assertValidNewAttendees,
  buildSingleOccurrenceOverride,
  buildUpdatedAttendeeRows,
  emitMeetingUpdatedEventsTx,
  parseMergedMeetingBody,
  persistSkippedResourcesTx,
} from './meeting-update.helpers.js';
import { MeetingResourcesSyncService } from './meeting-resources-sync.service.js';
import { MeetingsQueryService } from './meetings-query.service.js';
import { MeetingsRepository } from './meetings.repository.js';
import {
  assertCompanyEventAccess,
  expandBookingHorizon,
  hasNewUnlockedId,
  sameRecurrenceRule,
  serializationRetryError,
} from './meetings-write.helpers.js';

/** Вычисляет верхнюю дату `recurrence_until` из правила повторения. */
function recurrenceUntilDate(rule: RecurrenceRule | null): Date | null {
  return rule?.until ? new Date(rule.until) : null;
}

/**
 * Сервис редактирования встреч и серий (`PATCH /calendar/events/:id`, #471 Р2/Р3):
 * реализует 4-шаговый протокол блокировок `resources → calendar_events → resource_bookings`,
 * режимы `this / following / all` (с пересчётом `count` хвоста), синхронизацию ресурсов и напоминаний.
 */
@Injectable()
export class MeetingUpdateService {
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
  ) {}

  /** Обновляет одиночную встречу, одно вхождение или серию (`this | following | all`). */
  async update(user: AuthUser, id: string, update: UpdateMeetingBody): Promise<Meeting> {
    const canManageAll = hasCalendarManageAll(user);
    const actor = await this.access.resolveActor(user);
    const { occurrenceStart: stamp, scope, ...patch } = update;

    const { targetEventId, focusOccurrenceStart } = await this.txRunner.runRetryable(async (tx) => {
      // Шаг 1–4 протокола локов (Р3): read → lock resources → lock event → re-check.
      const preEvent = await this.repo.findById(id, tx);
      if (!preEvent) {
        throw new DomainException(ErrorCode.CALENDAR_EVENT_NOT_FOUND, ui.calendar.meetings.missing);
      }
      const nextResourcesHint = patch.resources ?? parseMeetingResources(preEvent.resourcesJson);
      const initialLockIds = await this.resourceSync.collectLockResourceIds(
        tx,
        id,
        nextResourcesHint,
      );
      const lockedRows = await this.resourcesRepo.lockByIdsForUpdate(initialLockIds, tx);
      const lockedMap = new Map(lockedRows.map((r) => [r.id, r]));
      await this.repo.lockEventForUpdate(id, tx);

      const event = await this.repo.findById(id, tx);
      if (!event) {
        throw new DomainException(ErrorCode.CALENDAR_EVENT_NOT_FOUND, ui.calendar.meetings.missing);
      }
      const actualLockIds = await this.resourceSync.collectLockResourceIds(
        tx,
        id,
        patch.resources ?? parseMeetingResources(event.resourcesJson),
      );
      if (hasNewUnlockedId(new Set(initialLockIds), actualLockIds)) {
        throw serializationRetryError();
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
      if (
        !canEditMeeting(
          { organizerId: event.organizerId, visibility: current.visibility },
          user.id,
          canManageAll,
        )
      ) {
        throw new DomainException(ErrorCode.CALENDAR_EVENT_NOT_FOUND, ui.calendar.meetings.missing);
      }

      const baseRule = parseRecurrenceRule(event.recurrenceJson);
      const single = Boolean(baseRule && scope === 'this');
      const split = Boolean(
        baseRule && scope === 'following' && Date.parse(stamp) !== event.startsAt.getTime(),
      );
      const existingAttendeeSet = new Set(current.attendees.map((a) => a.userId));
      const nextBody = parseMergedMeetingBody(current, event.organizerId, patch, single);
      assertCompanyEventAccess(user, nextBody.isCompanyEvent);
      await assertValidNewAttendees(this.users, tx, nextBody.attendeeIds, existingAttendeeSet);

      const timeOrRuleChanged =
        Date.parse(current.startsAt) !== Date.parse(nextBody.startsAt) ||
        Date.parse(current.endsAt) !== Date.parse(nextBody.endsAt) ||
        (!single && !sameRecurrenceRule(nextBody.recurrence, baseRule));

      const oldAudience = new Set([event.organizerId, ...current.attendees.map((a) => a.userId)]);
      const nextAttendeeIds = [...new Set(nextBody.attendeeIds)].filter(
        (uid) => uid !== event.organizerId,
      );
      const newlyInvited = nextAttendeeIds.filter((uid) => !oldAudience.has(uid));
      const existingRecipients = nextAttendeeIds.filter(
        (uid) => oldAudience.has(uid) && uid !== user.id,
      );

      let resultEventId = event.id;
      let focusOcc = stamp;
      const stampDate = new Date(stamp);
      const conflictPolicy = update.conflictPolicy ?? 'fail';

      if (single) {
        await this.resourceSync.releaseForEventTx(
          tx,
          event.id,
          (k) => Date.parse(k) === stampDate.getTime(),
        );
        const { skippedByOccurrence } = await this.resourceSync.reserveForOccurrencesTx(tx, {
          user,
          actor,
          eventId: event.id,
          organizerId: event.organizerId,
          title: nextBody.title,
          visibility: nextBody.visibility,
          repeating: true,
          occurrences: [
            {
              occurrenceStart: stamp,
              period: { startsAt: nextBody.startsAt, endsAt: nextBody.endsAt },
            },
          ],
          resources: nextBody.resources,
          conflictPolicy,
          lockedMap,
        });
        const prevEx = event.exceptions.find(
          (e) => e.occurrenceStart.getTime() === stampDate.getTime(),
        );
        const overrideData = buildSingleOccurrenceOverride({
          nextBody,
          nextAttendeeIds,
          skippedResourceIds: skippedByOccurrence.get(stamp) ?? [],
          timeOrRuleChanged,
          prevOverrideRsvpJson: prevEx?.overrideRsvpJson,
        });
        await this.repo.upsertException(
          event.id,
          stampDate,
          { id: randomUUID(), eventId: event.id, occurrenceStart: stampDate, ...overrideData },
          overrideData,
          tx,
        );
        await this.reminders.syncForEventTx(tx, event.id);
      } else if (split && baseRule) {
        const tailEventId = randomUUID();
        resultEventId = tailEventId;
        const headUntil = new Date(stampDate.getTime() - 1);
        const headRule: RecurrenceRule = {
          ...baseRule,
          until: headUntil.toISOString(),
          count: undefined,
        };
        await this.repo.updateEvent(
          event.id,
          {
            recurrenceJson: headRule as unknown as Prisma.InputJsonValue,
            recurrenceUntil: headUntil,
          },
          tx,
        );
        await this.resourceSync.releaseForEventTx(
          tx,
          event.id,
          (k) => Date.parse(k) >= stampDate.getTime(),
        );

        const tailRule =
          patch.recurrence !== undefined
            ? nextBody.recurrence
            : computeTailRecurrenceRule(event, baseRule, stamp);
        const prevAttendeeMap = new Map(event.attendees.map((a) => [a.userId, a]));
        const tailAttendees = buildUpdatedAttendeeRows(
          tailEventId,
          event.organizerId,
          nextAttendeeIds,
          prevAttendeeMap,
          timeOrRuleChanged,
        );
        await this.repo.createEvent(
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
            recurrenceUntil: recurrenceUntilDate(tailRule),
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
        if (timeOrRuleChanged) {
          await this.repo.deleteExceptions(event.id, tx, stampDate);
          focusOcc = nextBody.startsAt;
        } else {
          await this.repo.moveExceptionsToEvent(event.id, tailEventId, stampDate, tx);
        }
        const tailOccs = expandBookingHorizon(
          nextBody.startsAt,
          nextBody.endsAt,
          tailRule,
          event.timezone,
        );
        const { skippedByOccurrence } = await this.resourceSync.reserveForOccurrencesTx(tx, {
          user,
          actor,
          eventId: tailEventId,
          organizerId: event.organizerId,
          title: nextBody.title,
          visibility: nextBody.visibility,
          repeating: Boolean(tailRule),
          occurrences: tailOccs,
          resources: nextBody.resources,
          conflictPolicy,
          lockedMap,
        });
        await persistSkippedResourcesTx(this.repo, tx, tailEventId, skippedByOccurrence);
        await this.reminders.syncForEventTx(tx, event.id);
        await this.reminders.syncForEventTx(tx, tailEventId);
        if (!tailRule) focusOcc = nextBody.startsAt;
      } else {
        const deltaMs = Date.parse(nextBody.startsAt) - Date.parse(current.startsAt);
        const newMasterStart = new Date(event.startsAt.getTime() + deltaMs);
        const newMasterEnd = new Date(
          newMasterStart.getTime() + (Date.parse(nextBody.endsAt) - Date.parse(nextBody.startsAt)),
        );
        await this.resourceSync.releaseForEventTx(tx, event.id, () => true);
        await this.repo.updateEvent(
          event.id,
          {
            title: nextBody.title.trim(),
            description: nextBody.description,
            startsAt: newMasterStart,
            endsAt: newMasterEnd,
            allDay: nextBody.allDay,
            recurrenceJson: (nextBody.recurrence ?? null) as unknown as Prisma.InputJsonValue,
            recurrenceUntil: recurrenceUntilDate(nextBody.recurrence),
            isCompanyEvent: nextBody.isCompanyEvent,
            visibility: nextBody.visibility,
            reminderMinutes: nextBody.reminderMinutes,
            resourcesJson: nextBody.resources as unknown as Prisma.InputJsonValue,
          },
          tx,
        );
        const prevAttendeeMap = new Map(event.attendees.map((a) => [a.userId, a]));
        await this.repo.replaceAttendees(
          event.id,
          buildUpdatedAttendeeRows(
            event.id,
            event.organizerId,
            nextAttendeeIds,
            prevAttendeeMap,
            timeOrRuleChanged,
          ),
          tx,
        );
        if (timeOrRuleChanged) {
          await this.repo.deleteExceptions(event.id, tx);
          focusOcc = nextBody.recurrence ? nextBody.startsAt : newMasterStart.toISOString();
        } else if (!nextBody.recurrence) {
          focusOcc = newMasterStart.toISOString();
        }
        const allOccs = expandBookingHorizon(
          newMasterStart.toISOString(),
          newMasterEnd.toISOString(),
          nextBody.recurrence,
          event.timezone,
        );
        const { skippedByOccurrence } = await this.resourceSync.reserveForOccurrencesTx(tx, {
          user,
          actor,
          eventId: event.id,
          organizerId: event.organizerId,
          title: nextBody.title,
          visibility: nextBody.visibility,
          repeating: Boolean(nextBody.recurrence),
          occurrences: allOccs,
          resources: nextBody.resources,
          conflictPolicy,
          lockedMap,
        });
        await persistSkippedResourcesTx(this.repo, tx, event.id, skippedByOccurrence);
        await this.reminders.syncForEventTx(tx, event.id);
      }

      const fullAudience = [...new Set([...oldAudience, event.organizerId, ...nextAttendeeIds])];
      await emitMeetingUpdatedEventsTx(this.events, tx, {
        actorId: user.id,
        resultEventId,
        focusOcc,
        title: nextBody.title.trim(),
        visibility: nextBody.visibility,
        startsAt: nextBody.startsAt,
        isCompanyEvent: nextBody.isCompanyEvent,
        wasCompanyEvent: event.isCompanyEvent,
        fullAudience,
        newlyInvited,
        existingRecipients,
      });
      return { targetEventId: resultEventId, focusOccurrenceStart: focusOcc };
    });

    return (await this.query.getById(user, targetEventId, focusOccurrenceStart)) as Meeting;
  }
}
