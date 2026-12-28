import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  ErrorCode,
  ui,
  type AuthUser,
  type Meeting,
  type UpdateMeetingBody,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { CalendarAccessService, hasCalendarManageAll } from '../calendar-access.service.js';
import { CalendarRemindersService } from '../reminders/calendar-reminders.service.js';
import { ResourcesRepository } from '../resources/resources.repository.js';
import {
  canEditMeeting,
  parseMeetingResources,
  parseRecurrenceRule,
  resolveTargetOccurrence,
} from './meeting-occurrence.helper.js';
import {
  applyFollowingSplitTx,
  applyMasterOrSingleUpdateTx,
} from './meeting-update-series.helper.js';
import { splitSingleSkippedResources } from './meeting-update-split.helper.js';
import { computeMeetingAccessRevoked } from './meeting-access-revoked.helper.js';
import {
  assertValidNewAttendees,
  buildSingleOccurrenceOverride,
  emitMeetingUpdatedEventsTx,
  hasPrivateVisibilityInScope,
  parseMergedMeetingBody,
} from './meeting-update.helpers.js';
import { MeetingResourcesSyncService } from './meeting-resources-sync.service.js';
import { MeetingsQueryService } from './meetings-query.service.js';
import { MeetingsRepository } from './meetings.repository.js';
import {
  assertCompanyEventAccess,
  hasNewUnlockedId,
  sameRecurrenceRule,
  serializationRetryError,
} from './meetings-write.helpers.js';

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

    const { targetEventId, focusOccurrenceStart } = await this.txRunner.runRetryable(
      async (tx) => {
        // Шаг 1–4 протокола локов (Р3): read → lock resources → lock event → re-check.
        // Учитываем `overrideResourcesJson` целевого вхождения (иначе при PATCH без `patch.resources`
        // переопределённые ресурсы дня не попадут в `lockedMap`).
        const preEvent = await this.repo.findById(id, tx);
        if (!preEvent) {
          throw new DomainException(
            ErrorCode.CALENDAR_EVENT_NOT_FOUND,
            ui.calendar.meetings.missing,
          );
        }
        const preCurrent = resolveTargetOccurrence(preEvent, stamp);
        const preExceptionResources =
          scope !== 'this'
            ? preEvent.exceptions.flatMap((ex) => parseMeetingResources(ex.overrideResourcesJson))
            : [];
        const nextResourcesHint = [
          ...(patch.resources ??
            (scope !== 'this'
              ? [...parseMeetingResources(preEvent.resourcesJson), ...(preCurrent?.resources ?? [])]
              : (preCurrent?.resources ?? parseMeetingResources(preEvent.resourcesJson)))),
          ...preExceptionResources,
        ];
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
          throw new DomainException(
            ErrorCode.CALENDAR_EVENT_NOT_FOUND,
            ui.calendar.meetings.missing,
          );
        }
        const current = resolveTargetOccurrence(event, stamp);
        if (!current) {
          throw new DomainException(
            ErrorCode.CALENDAR_EVENT_NOT_FOUND,
            ui.calendar.meetings.missing,
          );
        }
        const actualExceptionResources =
          scope !== 'this'
            ? event.exceptions.flatMap((ex) => parseMeetingResources(ex.overrideResourcesJson))
            : [];
        const actualLockIds = await this.resourceSync.collectLockResourceIds(tx, id, [
          ...(patch.resources ??
            (scope !== 'this'
              ? [...parseMeetingResources(event.resourcesJson), ...current.resources]
              : current.resources)),
          ...actualExceptionResources,
        ]);
        if (hasNewUnlockedId(new Set(initialLockIds), actualLockIds)) {
          throw serializationRetryError();
        }

        const baseRule = parseRecurrenceRule(event.recurrenceJson);
        const single = Boolean(baseRule && scope === 'this');
        const stampDate = new Date(stamp);
        // Проверка прав СТРОГО ДО проверки cancelledAt (защита от 409-оракула) и приватности серии у админа.
        const hasPrivateInScope = hasPrivateVisibilityInScope(event, scope, stampDate, single);
        if (
          !canEditMeeting(
            {
              organizerId: event.organizerId,
              visibility: hasPrivateInScope ? 'private' : current.visibility,
            },
            user.id,
            canManageAll,
          )
        ) {
          throw new DomainException(
            ErrorCode.CALENDAR_EVENT_NOT_FOUND,
            ui.calendar.meetings.missing,
          );
        }
        if (current.cancelledAt) {
          throw new DomainException(
            ErrorCode.CALENDAR_EVENT_CANCELLED,
            ui.calendar.meetings.cancelled,
          );
        }

        const split = Boolean(
          baseRule && scope === 'following' && Date.parse(stamp) !== event.startsAt.getTime(),
        );
        const existingAttendeeSet = new Set(
          (single ? current.attendees : event.attendees).map((a) => a.userId),
        );
        const nextBody = parseMergedMeetingBody(current, event.organizerId, patch, single, event);
        assertCompanyEventAccess(user, nextBody.isCompanyEvent);
        await assertValidNewAttendees(this.users, tx, nextBody.attendeeIds, existingAttendeeSet);

        const timeOrRuleChanged =
          (patch.startsAt !== undefined &&
            Date.parse(current.startsAt) !== Date.parse(nextBody.startsAt)) ||
          (patch.endsAt !== undefined &&
            Date.parse(current.endsAt) !== Date.parse(nextBody.endsAt)) ||
          (!single && !sameRecurrenceRule(nextBody.recurrence, baseRule));

        const oldAudience = new Set([
          event.organizerId,
          ...(single ? current.attendees : event.attendees).map((a) => a.userId),
        ]);
        const nextAttendeeIds = [...new Set(nextBody.attendeeIds)].filter(
          (uid) => uid !== event.organizerId,
        );
        const newlyInvited = nextAttendeeIds.filter((uid) => !oldAudience.has(uid));
        const existingRecipients = nextAttendeeIds.filter(
          (uid) => oldAudience.has(uid) && uid !== user.id,
        );

        let resultEventId = event.id;
        let focusOcc: string | undefined = stamp;
        const conflictPolicy = update.conflictPolicy ?? 'fail';

        if (single) {
          await this.resourceSync.releaseForEventTx(
            tx,
            event.id,
            (k) => Date.parse(k) === stampDate.getTime(),
          );
          // Правка названия/описания одного вхождения не должна заново упираться
          // в конфликт ресурса, который уже был пропущен при `conflictPolicy: 'skip'`.
          const { toReserve, preservedSkippedIds } = splitSingleSkippedResources(
            nextBody.resources,
            current,
            patch.resources !== undefined,
            timeOrRuleChanged,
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
            resources: toReserve,
            conflictPolicy,
            lockedMap,
          });
          const skippedResourceIds = [
            ...new Set([...preservedSkippedIds, ...(skippedByOccurrence.get(stamp) ?? [])]),
          ];
          const prevEx = event.exceptions.find(
            (e) => e.occurrenceStart.getTime() === stampDate.getTime(),
          );
          const overrideData = buildSingleOccurrenceOverride({
            nextBody,
            nextAttendeeIds,
            skippedResourceIds,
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
          const res = await applyFollowingSplitTx(
            { repo: this.repo, resourceSync: this.resourceSync, reminders: this.reminders },
            tx,
            {
              user,
              actor,
              event,
              baseRule,
              stamp,
              stampDate,
              nextBody,
              nextAttendeeIds,
              patchRecurrenceDefined: patch.recurrence !== undefined,
              timeOrRuleChanged,
              conflictPolicy,
              lockedMap,
            },
          );
          resultEventId = res.tailEventId;
          focusOcc = res.focusOcc;
        } else {
          focusOcc = await applyMasterOrSingleUpdateTx(
            { repo: this.repo, resourceSync: this.resourceSync, reminders: this.reminders },
            tx,
            {
              user,
              actor,
              event,
              currentStartsAt: current.startsAt,
              patchStartsAtDefined: patch.startsAt !== undefined,
              patchEndsAtDefined: patch.endsAt !== undefined,
              nextBody,
              nextAttendeeIds,
              timeOrRuleChanged,
              conflictPolicy,
              lockedMap,
              initialFocusOcc: focusOcc,
            },
          );
        }

        const fullAudience = [...new Set([...oldAudience, event.organizerId, ...nextAttendeeIds])];
        const accessRevoked = computeMeetingAccessRevoked({
          event,
          single,
          split,
          timeOrRuleChanged,
          stampDate,
          oldAudience,
          nextAttendeeIds,
          nextIsCompanyEvent: nextBody.isCompanyEvent,
          nextVisibility: nextBody.visibility,
        });
        await emitMeetingUpdatedEventsTx(this.events, tx, {
          actorId: user.id,
          resultEventId,
          focusOcc: focusOcc ?? nextBody.startsAt,
          title: nextBody.title.trim(),
          visibility: nextBody.visibility,
          startsAt: nextBody.startsAt,
          isCompanyEvent: nextBody.isCompanyEvent,
          wasCompanyEvent: event.isCompanyEvent,
          fullAudience,
          newlyInvited,
          existingRecipients,
          accessRevoked,
        });
        return { targetEventId: resultEventId, focusOccurrenceStart: focusOcc };
      },
      { attempts: 4 },
    );

    return (await this.query.getById(user, targetEventId, focusOccurrenceStart)) as Meeting;
  }
}
