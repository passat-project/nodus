import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional, forwardRef } from '@nestjs/common';
import {
  ErrorCode,
  ui,
  type AuthUser,
  type MeetingInterval,
  type MeetingResourceInput,
  type ResourceAccessActor,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import { BookingAvailabilityService } from '../bookings/booking-availability.service.js';
import { resolveInitialBookingStatus } from '../bookings/booking-events.helper.js';
import {
  groupBusyByResource,
  pickFreeResourcePair,
  recordBusySlot,
  usedSlotsForInterval,
  type PickedSlot,
} from '../bookings/booking-slot-picker.helper.js';
import { ResourceBookingsRepository } from '../bookings/resource-bookings.repository.js';
import { CalendarAccessService } from '../calendar-access.service.js';
import { CalendarRemindersService } from '../reminders/calendar-reminders.service.js';
import { ResourcesRepository, type LockedResourceRow } from '../resources/resources.repository.js';
import {
  buildMeetingBookingRows,
  detachMeetingBookingsTx,
  finalizeMeetingBookingsTx,
  type DetachedMeetingBooking,
} from './meeting-resources-detach.helper.js';
import {
  detachLinkedResourceFromMeetingsTx,
  meetingResourceInputKey,
  prepareMeetingResourceInputsTx,
} from './meeting-resources-linked.helper.js';
import { MeetingsRepository } from './meetings.repository.js';

/** Вхождение встречи для резервирования ресурсов с опциональными per-occurrence переопределениями. */
export interface MeetingBookingOccurrenceInput {
  occurrenceStart: string;
  period: MeetingInterval;
  title?: string;
  visibility?: 'default' | 'private';
  resources?: readonly MeetingResourceInput[];
}

/** Результат бронирования одного ресурса встречи на набор вхождений. */
export interface MeetingResourceReserveResult {
  /** Карта `occurrenceStartIso -> skippedResourceIds[]` (заполняется при `conflictPolicy: 'skip'`). */
  skippedByOccurrence: Map<string, string[]>;
}

/**
 * Сервис атомарной синхронизации «Встреча ↔ Мульти-ресурсы (#470/#471)»:
 * - собирает полный набор `resourceId` для детерминированной блокировки `ORDER BY id ASC FOR UPDATE`
 *   строго ДО блокировки `calendar_events` (4-шаговый протокол Р3);
 * - создаёт/пересобирает/отменяет брони 1..N ресурсов (со связанными ресурсами и `customFields`)
 *   внутри одной транзакции со встречей;
 * - обрабатывает обратное отцепление ресурса при отмене/отклонении брони администратором.
 */
@Injectable()
export class MeetingResourcesSyncService {
  constructor(
    private readonly bookingsRepo: ResourceBookingsRepository,
    private readonly resourcesRepo: ResourcesRepository,
    private readonly availability: BookingAvailabilityService,
    private readonly access: CalendarAccessService,
    private readonly meetingsRepo: MeetingsRepository,
    private readonly events: EventBus,
    @Inject(forwardRef(() => CUSTOM_FIELD_REGISTRY))
    private readonly cfRegistry: CustomFieldRegistry,
    @Optional() private readonly reminders?: CalendarRemindersService,
  ) {}

  /** Собирает все `resourceId` (существующие брони события + новые входы + кандидаты связанных типов). */
  async collectLockResourceIds(
    tx: TransactionClient,
    eventId: string | null,
    inputs: readonly MeetingResourceInput[],
  ): Promise<string[]> {
    const ids = new Set<string>();
    if (eventId) {
      const existing = await this.meetingsRepo.findBookingsByEventIds([eventId], tx);
      for (const b of existing) {
        ids.add(b.resourceId);
        for (const child of b.linkedChildBookings) ids.add(child.resourceId);
      }
    }
    const seenInputs = new Set<string>();
    for (const item of inputs) {
      const dedupKey = `${item.resourceId}:${Boolean(item.withLinked)}:${item.linkedResourceId ?? ''}`;
      if (seenInputs.has(dedupKey)) continue;
      seenInputs.add(dedupKey);
      ids.add(item.resourceId);
      if (item.linkedResourceId) ids.add(item.linkedResourceId);
      try {
        const resolved = await this.availability.resolveCandidates(
          { mode: 'resource', resourceId: item.resourceId },
          item.withLinked,
          item.linkedResourceId,
          tx,
        );
        for (const id of [...resolved.primaryIds, ...resolved.linkedIds]) ids.add(id);
      } catch {
        // Ошибку несуществующего/недоступного ресурса валидирует `reserveForOccurrencesTx` под локами.
      }
    }
    return [...ids];
  }

  /** Отменяет активные брони встречи (и их дочерние брони водителей) по фильтру вхождений. */
  async releaseForEventTx(
    tx: TransactionClient,
    eventId: string,
    matches: (occurrenceStartIso: string) => boolean,
  ): Promise<void> {
    const existing = await this.meetingsRepo.findBookingsByEventIds([eventId], tx);
    const parentIds: string[] = [];
    for (const b of existing) {
      if (b.status !== 'pending' && b.status !== 'confirmed') continue;
      const key = (b.eventOccurrenceStart ?? b.startsAt).toISOString();
      if (matches(key)) parentIds.push(b.id);
    }
    if (parentIds.length === 0) return;
    await this.resourcesRepo.cancelBookingsWithChildren(parentIds, tx);
    await this.reminders?.cancelForBookingsTx(tx, parentIds);
  }

  /**
   * Атомарно резервирует 1..N ресурсов встречи для переданных вхождений внутри транзакции,
   * где ресурсы уже заблокированы `lockByIdsForUpdate` (порядок `resources → calendar_events → bookings`).
   */
  async reserveForOccurrencesTx(
    tx: TransactionClient,
    input: {
      user: AuthUser;
      actor: ResourceAccessActor;
      eventId: string;
      organizerId: string;
      title: string;
      visibility: 'default' | 'private';
      repeating: boolean;
      occurrences: ReadonlyArray<MeetingBookingOccurrenceInput>;
      resources: readonly MeetingResourceInput[];
      conflictPolicy: 'fail' | 'skip';
      lockedMap: ReadonlyMap<string, LockedResourceRow>;
    },
  ): Promise<MeetingResourceReserveResult> {
    const skippedByOccurrence = new Map<string, string[]>();
    if (input.occurrences.length === 0) return { skippedByOccurrence };

    // Собираем уникальный набор ресурсов с учётом per-occurrence переопределений исключений.
    const uniqueInputs = new Map<string, MeetingResourceInput>();
    for (const occ of input.occurrences) {
      const occRes = occ.resources ?? input.resources;
      for (const item of occRes) {
        const key = meetingResourceInputKey(item);
        if (!uniqueInputs.has(key)) uniqueInputs.set(key, item);
      }
    }
    if (uniqueInputs.size === 0) return { skippedByOccurrence };

    const { preparedByKey, allCandidateIds } = await prepareMeetingResourceInputsTx(
      { availability: this.availability, access: this.access, cfRegistry: this.cfRegistry },
      tx,
      { user: input.user, actor: input.actor, uniqueInputs },
    );

    const minStart = new Date(
      Math.min(...input.occurrences.map((o) => Date.parse(o.period.startsAt))),
    );
    const maxEnd = new Date(Math.max(...input.occurrences.map((o) => Date.parse(o.period.endsAt))));
    const busyRows = await this.bookingsRepo.findBusyInRange(
      [...allCandidateIds],
      minStart,
      maxEnd,
      undefined,
      tx,
    );
    const busyByRes = groupBusyByResource(busyRows);

    const parentRows: Prisma.ResourceBookingCreateManyInput[] = [];
    const childRows: Prisma.ResourceBookingCreateManyInput[] = [];
    const createdByKey = new Map<
      string,
      {
        firstParentId: string;
        count: number;
        type: Awaited<ReturnType<BookingAvailabilityService['resolveCandidates']>>['type'];
        linkedType: Awaited<
          ReturnType<BookingAvailabilityService['resolveCandidates']>
        >['linkedType'];
      }
    >();

    for (const occ of input.occurrences) {
      const occRes = occ.resources ?? input.resources;
      const occVis = occ.visibility ?? input.visibility;
      const occTitle = occ.title ?? input.title;
      const hideDetails = occVis === 'private';
      const bookingTitle = hideDetails ? ui.calendar.meetings.privatePlaceholder : occTitle.trim();
      const occStart = new Date(occ.period.startsAt);
      const occEnd = new Date(occ.period.endsAt);

      for (const item of occRes) {
        const key = meetingResourceInputKey(item);
        const entry = preparedByKey.get(key)!;
        const lockIds = [...new Set([...entry.resolved.primaryIds, ...entry.resolved.linkedIds])];
        const usedByRes = usedSlotsForInterval(busyByRes, lockIds, occStart, occEnd);
        const { primary, linked }: { primary: PickedSlot | null; linked: PickedSlot | null } =
          pickFreeResourcePair({
            primaryIds: entry.resolved.primaryIds,
            linkedIds: entry.resolved.linkedIds,
            needLinked: entry.needLinked,
            lockedMap: input.lockedMap,
            usedByRes,
          });

        if (!primary || (entry.needLinked && !linked)) {
          if (input.repeating && input.conflictPolicy === 'skip') {
            const list = skippedByOccurrence.get(occ.occurrenceStart) ?? [];
            list.push(entry.item.resourceId);
            skippedByOccurrence.set(occ.occurrenceStart, list);
            continue;
          }
          throw new DomainException(
            ErrorCode.RESOURCE_BOOKING_CONFLICT,
            ui.calendar.meetings.resourceConflict,
            { resourceId: entry.item.resourceId, startsAt: occ.period.startsAt },
          );
        }

        const status = resolveInitialBookingStatus({
          access: this.access,
          actor: input.actor,
          viewer: entry.viewer,
          linkedViewer: entry.linkedViewer,
          typeRequiresApproval: entry.resolved.type.requiresApproval,
          linkedRequiresApproval:
            entry.needLinked && Boolean(entry.resolved.linkedType?.requiresApproval),
          primaryOwnerId: primary.ownerUserId,
          linkedOwnerId: linked?.ownerUserId ?? null,
        });

        recordBusySlot(busyByRes, primary.id, occStart, occEnd, primary.slot);
        if (linked) recordBusySlot(busyByRes, linked.id, occStart, occEnd, linked.slot);

        const parentId = randomUUID();
        const existingBucket = createdByKey.get(key);
        if (existingBucket) {
          existingBucket.count += 1;
        } else {
          createdByKey.set(key, {
            firstParentId: parentId,
            count: 1,
            type: entry.resolved.type,
            linkedType: entry.resolved.linkedType,
          });
        }
        const pair = buildMeetingBookingRows({
          parentId,
          eventId: input.eventId,
          occurrenceStart: new Date(occ.occurrenceStart),
          organizerId: input.organizerId,
          actorId: input.user.id,
          bookingTitle,
          startsAt: occStart,
          endsAt: occEnd,
          status,
          hideDetails,
          customFields: entry.preparedFields as unknown as Prisma.InputJsonValue,
          primary,
          linked,
        });
        parentRows.push(pair.parent);
        if (pair.child) childRows.push(pair.child);
      }
    }

    await this.bookingsRepo.createManyBookings(parentRows, tx);
    if (childRows.length > 0) {
      await this.bookingsRepo.createManyBookings(childRows, tx);
    }

    await finalizeMeetingBookingsTx(
      {
        bookingsRepo: this.bookingsRepo,
        access: this.access,
        events: this.events,
        reminders: this.reminders,
      },
      tx,
      { actorId: input.user.id, parentRows, createdByResource: [...createdByKey.values()] },
    );

    return { skippedByOccurrence };
  }

  /** Детерминированно блокирует `calendar_events` (после `resources` и ДО `resource_bookings`). */
  async lockMeetingEventsForBookingsTx(
    tx: TransactionClient,
    eventIds: readonly string[],
  ): Promise<void> {
    await this.meetingsRepo.lockEventsForUpdate(eventIds, tx);
  }

  /**
   * Обратное отцепление ресурса при отмене или отклонении брони администратором/ответственным (Р3):
   * фиксирует `detachedResourceIds` в исключении и уведомляет организатора встречи.
   */
  async handleBookingsDetachedTx(
    tx: TransactionClient,
    bookings: readonly DetachedMeetingBooking[],
    actorId: string,
    reason: string | null,
  ): Promise<void> {
    await detachMeetingBookingsTx(this.meetingsRepo, this.events, tx, bookings, actorId, reason);
  }

  /** Снимает архивированный опциональный связанный ресурс со встреч и уведомляет UI. */
  async handleLinkedResourceDetachedTx(
    tx: TransactionClient,
    archivedLinkedResourceId: string,
    bookings: ReadonlyArray<{
      eventId: string | null;
      resourceId: string;
      eventOccurrenceStart?: Date | null;
      startsAt: Date;
    }>,
    actorId: string,
    eventsAlreadyLocked = false,
  ): Promise<void> {
    await detachLinkedResourceFromMeetingsTx(this.meetingsRepo, this.events, tx, {
      archivedLinkedResourceId,
      bookings,
      actorId,
      eventsAlreadyLocked,
    });
  }
}
