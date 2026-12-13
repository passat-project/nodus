import { randomUUID } from 'node:crypto';
import { CALENDAR_EVENTS, RESOURCE_EVENTS } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { resolvePendingApprovalManagers } from '../bookings/booking-events.helper.js';
import type { BookingWithRelations } from '../bookings/booking-include.js';
import { buildBookingCreatedPayload } from '../bookings/booking-slot-picker.helper.js';
import type { ResourceBookingsRepository } from '../bookings/resource-bookings.repository.js';
import type { CalendarAccessService } from '../calendar-access.service.js';
import type { CalendarRemindersService } from '../reminders/calendar-reminders.service.js';
import type { MeetingsRepository } from './meetings.repository.js';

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
      count: number;
      type: Parameters<typeof resolvePendingApprovalManagers>[0]['type'];
      linkedType: Parameters<typeof resolvePendingApprovalManagers>[0]['linkedType'];
    }>;
  },
): Promise<void> {
  for (const row of input.parentRows) {
    if (deps.reminders && row.endsAt instanceof Date && row.startsAt instanceof Date) {
      await deps.reminders.syncBookingReturnReminderTx(tx, {
        id: row.id!,
        holderUserId: row.holderUserId,
        startsAt: row.startsAt,
        endsAt: row.endsAt,
        status: row.status ?? 'confirmed',
      });
    }
  }
  for (const item of input.createdByResource) {
    const first = await deps.bookingsRepo.findById(item.firstParentId, tx);
    if (!first) continue;
    const managers = await resolvePendingApprovalManagers({
      first,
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
  bookings: readonly BookingWithRelations[],
  actorId: string,
  reason: string | null,
): Promise<void> {
  const meetingBookings = bookings.filter((b) => b.eventId !== null);
  if (meetingBookings.length === 0) return;

  const byEvent = new Map<string, BookingWithRelations[]>();
  for (const b of meetingBookings) {
    const list = byEvent.get(b.eventId!) ?? [];
    list.push(b);
    byEvent.set(b.eventId!, list);
  }

  for (const [eventId, list] of byEvent) {
    await meetingsRepo.lockEventForUpdate(eventId, tx);
    const event = await meetingsRepo.findById(eventId, tx);
    if (!event || event.cancelledAt) continue;

    for (const b of list) {
      const occStart = b.eventOccurrenceStart ?? b.startsAt;
      const existingEx = event.exceptions.find(
        (ex) => ex.occurrenceStart.getTime() === occStart.getTime(),
      );
      const detached = [...new Set([...(existingEx?.detachedResourceIds ?? []), b.resourceId])];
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
