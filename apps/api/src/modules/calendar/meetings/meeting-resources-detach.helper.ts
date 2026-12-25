import { randomUUID } from 'node:crypto';
import { CALENDAR_EVENTS, RESOURCE_EVENTS } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { buildBookingCreatedPayload } from '../bookings/booking-slot-picker.helper.js';
import type { ResourceBookingsRepository } from '../bookings/resource-bookings.repository.js';
import type { CalendarAccessService } from '../calendar-access.service.js';
import {
  resolveApprovalManagersForBookingIds,
  type ApprovalTypeMeta,
} from '../bookings/booking-approval.helper.js';
import type { BookingReturnReminderInput } from '../reminders/calendar-reminders.service.js';
import type { CalendarRemindersService } from '../reminders/calendar-reminders.service.js';
import { activeChildOf, type BookingWithRelations } from '../bookings/booking-include.js';
import type { ResourcesRepository } from '../resources/resources.repository.js';
import type { MeetingResourcesSyncService } from './meeting-resources-sync.service.js';
import type { MeetingsRepository } from './meetings.repository.js';

/** Блокирует `resources` и связанные `calendar_events` в каноническом порядке `resources → calendar_events` (Р3). */
export async function lockResourcesAndMeetingEventsTx(
  tx: TransactionClient,
  targets: readonly BookingWithRelations[],
  resourcesRepo: ResourcesRepository,
  meetingResourcesSync?: MeetingResourcesSyncService,
): Promise<{ resourceIds: Set<string>; eventIds: Set<string> }> {
  const resIds = [
    ...new Set(
      targets.flatMap((t) => {
        const c = activeChildOf(t);
        return c ? [t.resourceId, c.resourceId] : [t.resourceId];
      }),
    ),
  ];
  const eventIds = [
    ...new Set(targets.map((t) => t.eventId).filter((eid): eid is string => Boolean(eid))),
  ];
  if (resIds.length > 0) {
    await resourcesRepo.lockByIdsForUpdate(resIds, tx);
  }
  if (eventIds.length > 0) {
    await meetingResourcesSync?.lockMeetingEventsForBookingsTx(tx, eventIds);
  }
  return { resourceIds: new Set(resIds), eventIds: new Set(eventIds) };
}

/** Отменяет `booking_return_due` и отцепляет от встреч отменённые/отклонённые брони в одной tx. */
export async function cleanupDetachedBookingsTx(
  tx: TransactionClient,
  targets: readonly BookingWithRelations[],
  actorId: string,
  reason: string | null,
  reminders?: CalendarRemindersService,
  meetingResourcesSync?: MeetingResourcesSyncService,
): Promise<void> {
  await reminders?.cancelForBookingsTx(
    tx,
    targets.map((t) => t.id),
  );
  if (targets.some((t) => Boolean(t.eventId))) {
    await meetingResourcesSync?.handleBookingsDetachedTx(tx, targets, actorId, reason);
  }
}

/** Синхронизирует батч напоминаний о возврате для обновлённых плановых вхождений брони. */
export async function syncReturnRemindersFromPlannedTx(
  tx: TransactionClient,
  reminders: CalendarRemindersService | undefined,
  planned: ReadonlyArray<{
    item: { id: string; holderUserId: string };
    nextStart: Date;
    nextEnd: Date | null;
    nextStatus: string;
  }>,
): Promise<void> {
  if (!reminders || planned.length === 0) return;
  await reminders.syncBookingReturnRemindersBatchTx(
    tx,
    planned.map((p) => ({
      id: p.item.id,
      holderUserId: p.item.holderUserId,
      startsAt: p.nextStart,
      endsAt: p.nextEnd,
      status: p.nextStatus,
    })),
    { isNew: false },
  );
}

/** Синхронизирует батч напоминаний о возврате для созданных строк `ResourceBookingCreateManyInput`. */
export async function syncReturnRemindersFromCreateRowsTx(
  tx: TransactionClient,
  reminders: CalendarRemindersService | undefined,
  rows: readonly Prisma.ResourceBookingCreateManyInput[],
): Promise<void> {
  if (!reminders || rows.length === 0) return;
  await reminders.syncBookingReturnRemindersBatchTx(
    tx,
    rows.map((row) => ({
      id: row.id!,
      holderUserId: row.holderUserId,
      startsAt: row.startsAt as Date,
      endsAt: (row.endsAt ?? null) as Date | null,
      status: row.status ?? 'confirmed',
    })),
    { isNew: true },
  );
}

/** Минимальная проекция брони для обратного отцепления от встречи (отмена/отклонение/архивация). */
export interface DetachedMeetingBooking {
  eventId: string | null;
  resourceId: string;
  eventOccurrenceStart?: Date | null;
  startsAt: Date;
  resource: { name: string };
}

/** Создаёт пару строк создания брони (основной и опциональный связанный ресурс) для встречи. */
export function buildMeetingBookingRows(input: {
  parentId: string;
  eventId: string;
  occurrenceStart: Date;
  organizerId: string;
  actorId: string;
  bookingTitle: string;
  startsAt: Date;
  endsAt: Date;
  status: string;
  hideDetails: boolean;
  customFields: Prisma.InputJsonValue;
  primary: { id: string; slot: number };
  linked: { id: string; slot: number } | null;
}): {
  parent: Prisma.ResourceBookingCreateManyInput;
  child: Prisma.ResourceBookingCreateManyInput | null;
} {
  const base = {
    eventId: input.eventId,
    eventOccurrenceStart: input.occurrenceStart,
    holderUserId: input.organizerId,
    createdById: input.actorId,
    title: input.bookingTitle,
    comment: null,
    startsAt: input.startsAt,
    endsAt: input.endsAt,
    status: input.status,
    hideDetails: input.hideDetails,
  };
  return {
    parent: {
      ...base,
      id: input.parentId,
      resourceId: input.primary.id,
      slotIndex: input.primary.slot,
      customFields: input.customFields,
    },
    child: input.linked
      ? {
          ...base,
          id: randomUUID(),
          resourceId: input.linked.id,
          linkedParentBookingId: input.parentId,
          slotIndex: input.linked.slot,
          customFields: {},
        }
      : null,
  };
}

/**
 * Планирует напоминания о возврате длительных броней и публикует `resource.booking_created`
 * после пакетного создания броней встречи (Р8).
 */
export async function finalizeMeetingBookingsTx(
  deps: {
    bookingsRepo: ResourceBookingsRepository;
    access: CalendarAccessService;
    events: EventBus;
    reminders?: CalendarRemindersService;
  },
  tx: TransactionClient,
  input: {
    actorId: string;
    parentRows: readonly Prisma.ResourceBookingCreateManyInput[];
    createdByResource: ReadonlyArray<{
      firstParentId: string;
      pendingParentIds?: readonly string[];
      count: number;
      type: ApprovalTypeMeta;
      linkedType: ApprovalTypeMeta | null;
    }>;
  },
): Promise<void> {
  if (deps.reminders) {
    const reminderInputs: BookingReturnReminderInput[] = [];
    for (const row of input.parentRows) {
      if (row.endsAt instanceof Date && row.startsAt instanceof Date) {
        reminderInputs.push({
          id: row.id!,
          holderUserId: row.holderUserId,
          startsAt: row.startsAt,
          endsAt: row.endsAt,
          status: row.status ?? 'confirmed',
        });
      }
    }
    await deps.reminders.syncBookingReturnRemindersBatchTx(tx, reminderInputs, { isNew: true });
  }
  for (const item of input.createdByResource) {
    const first = await deps.bookingsRepo.findById(item.firstParentId, tx);
    if (!first) continue;
    const pendingIds = item.pendingParentIds ?? (first.status === 'pending' ? [first.id] : []);
    const managers = await resolveApprovalManagersForBookingIds({
      pendingIds,
      firstRow: first,
      firstRowId: item.firstParentId,
      bookingsRepo: deps.bookingsRepo,
      type: item.type,
      linkedType: item.linkedType,
      access: deps.access,
      tx,
    });
    await deps.events.emit(
      tx,
      RESOURCE_EVENTS.BOOKING_CREATED,
      buildBookingCreatedPayload(first, {
        seriesId: null,
        occurrencesCount: item.count,
        approvalRequested: pendingIds.length > 0,
        approvalManagerUserIds: managers,
      }),
      { actorId: input.actorId, aggregateType: 'resource_booking', aggregateId: first.id },
    );
  }
}

/**
 * Обратное отцепление ресурса при отмене или отклонении брони администратором/ответственным (Р3):
 * фиксирует `detachedResourceIds` в исключении и уведомляет организатора встречи.
 */
export async function detachMeetingBookingsTx(
  meetingsRepo: MeetingsRepository,
  events: EventBus,
  tx: TransactionClient,
  bookings: readonly DetachedMeetingBooking[],
  actorId: string,
  reason: string | null,
): Promise<void> {
  const meetingBookings = bookings.filter((b) => b.eventId !== null);
  if (meetingBookings.length === 0) return;

  const byEvent = new Map<string, DetachedMeetingBooking[]>();
  for (const b of meetingBookings) {
    const list = byEvent.get(b.eventId!) ?? [];
    list.push(b);
    byEvent.set(b.eventId!, list);
  }

  // Блокируем все затронутые встречи в детерминированном порядке `ORDER BY id ASC` (защита от deadlock).
  const sortedEventIds = [...byEvent.keys()].sort();
  await meetingsRepo.lockEventsForUpdate(sortedEventIds, tx);

  for (const eventId of sortedEventIds) {
    const list = byEvent.get(eventId)!;
    const event = await meetingsRepo.findById(eventId, tx);
    if (!event || event.cancelledAt) continue;

    // Группируем отцепляемые ресурсы по вхождению, чтобы не терять 2-й ресурс при перезаписи.
    const byOcc = new Map<number, { occStart: Date; resourceIds: Set<string> }>();
    for (const b of list) {
      const occStart = b.eventOccurrenceStart ?? b.startsAt;
      const ms = occStart.getTime();
      const bucket = byOcc.get(ms) ?? { occStart, resourceIds: new Set<string>() };
      bucket.resourceIds.add(b.resourceId);
      byOcc.set(ms, bucket);
    }
    for (const { occStart, resourceIds } of byOcc.values()) {
      const existingEx = event.exceptions.find(
        (ex) => ex.occurrenceStart.getTime() === occStart.getTime(),
      );
      const detached = [...new Set([...(existingEx?.detachedResourceIds ?? []), ...resourceIds])];
      await meetingsRepo.upsertException(
        eventId,
        occStart,
        { id: randomUUID(), eventId, occurrenceStart: occStart, detachedResourceIds: detached },
        { detachedResourceIds: detached },
        tx,
      );
    }

    const first = list[0]!;
    await events.emit(
      tx,
      CALENDAR_EVENTS.RESOURCE_DETACHED,
      {
        eventId: event.id,
        occurrenceStart: (first.eventOccurrenceStart ?? first.startsAt).toISOString(),
        title: event.title,
        visibility: event.visibility as 'default' | 'private',
        startsAt: first.startsAt.toISOString(),
        recipientIds: [event.organizerId],
        actorId,
        reason,
        resourceName: first.resource.name,
      },
      { actorId, aggregateType: 'calendar_event', aggregateId: event.id },
    );

    const audience = [...new Set([event.organizerId, ...event.attendees.map((a) => a.userId)])];
    await events.emit(
      tx,
      CALENDAR_EVENTS.EVENT_CHANGED,
      {
        eventId: event.id,
        change: 'resources',
        isCompanyEvent: event.isCompanyEvent,
        audience,
      },
      { actorId, aggregateType: 'calendar_event', aggregateId: event.id },
    );
  }
}
