import { randomUUID } from 'node:crypto';
import {
  DEFAULT_CALENDAR_TIMEZONE,
  expandRecurrence,
  type CreateResourceBookingBody,
  type CustomFieldValue,
  type ResourceBookingEventPayload,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import type { LockedResourceRow } from '../resources/resources.repository.js';
import { findFirstFreeSlot } from './booking-conflict.helpers.js';
import type {
  BookingWithRelations,
  ResourceBookingsRepository,
} from './resource-bookings.repository.js';

/** Сохраняет одно вхождение бронирования (и при необходимости серию + дочернюю бронь водителя). */
export async function persistBookingOccurrence(
  repo: ResourceBookingsRepository,
  tx: TransactionClient,
  input: {
    body: CreateResourceBookingBody;
    userId: string;
    holderUserId: string;
    occStart: Date;
    occEnd: Date | null;
    primary: PickedSlot;
    linked: PickedSlot | null;
    status: 'pending' | 'confirmed';
    seriesId: string | null;
    preparedFields: Record<string, CustomFieldValue>;
  },
): Promise<{ parentRow: BookingWithRelations; seriesId: string | null }> {
  let seriesId = input.seriesId;
  if (input.body.recurrence && !seriesId && input.occEnd) {
    seriesId = randomUUID();
    await repo.createSeries(
      {
        id: seriesId,
        resourceId: input.primary.id,
        linkedResourceId: input.linked?.id ?? null,
        holderUserId: input.holderUserId,
        createdById: input.userId,
        recurrenceJson: input.body.recurrence as unknown as Prisma.InputJsonValue,
        timezone: DEFAULT_CALENDAR_TIMEZONE,
        startsAt: input.occStart,
        durationMinutes: Math.max(
          1,
          Math.round((input.occEnd.getTime() - input.occStart.getTime()) / 60_000),
        ),
        untilAt: input.body.recurrence.until ? new Date(input.body.recurrence.until) : null,
      },
      tx,
    );
  }

  const parentId = randomUUID();
  const parentRow = await repo.createBooking(
    {
      id: parentId,
      resourceId: input.primary.id,
      seriesId,
      holderUserId: input.holderUserId,
      createdById: input.userId,
      title: input.body.title.trim(),
      comment: input.body.comment ?? null,
      startsAt: input.occStart,
      endsAt: input.occEnd,
      slotIndex: input.primary.slot,
      status: input.status,
      hideDetails: input.body.hideDetails ?? false,
      customFields: input.preparedFields as unknown as Prisma.InputJsonValue,
    },
    tx,
  );

  if (input.linked) {
    await repo.createBooking(
      {
        id: randomUUID(),
        resourceId: input.linked.id,
        seriesId,
        linkedParentBookingId: parentId,
        holderUserId: input.holderUserId,
        createdById: input.userId,
        title: input.body.title.trim(),
        comment: input.body.comment ?? null,
        startsAt: input.occStart,
        endsAt: input.occEnd,
        slotIndex: input.linked.slot,
        status: input.status,
        hideDetails: input.body.hideDetails ?? false,
        customFields: {},
      },
      tx,
    );
  }
  return { parentRow, seriesId };
}

/** Разворачивает правило повторения в массив вхождений `[startsAt, endsAt]`. */
export function expandBookingOccurrences(
  body: CreateResourceBookingBody,
): Array<{ startsAt: string; endsAt: string | null }> {
  if (!body.recurrence || !body.endsAt) {
    return [{ startsAt: body.startsAt, endsAt: body.endsAt }];
  }
  const durationMinutes = Math.max(
    1,
    Math.round((Date.parse(body.endsAt) - Date.parse(body.startsAt)) / 60_000),
  );
  return expandRecurrence({ startsAt: body.startsAt, durationMinutes, rule: body.recurrence })
    .occurrences;
}

/** Выбранный свободный слот ресурса при создании бронирования. */
export interface PickedSlot {
  id: string;
  slot: number;
  ownerUserId: string | null;
}

/**
 * Подбирает первую свободную пару `(primary, linked)` среди заблокированных `FOR UPDATE` ресурсов
 * с учётом уже занятых слотов `usedByRes` (в детерминированном порядке `primaryIds` / `linkedIds`).
 */
export function pickFreeResourcePair(input: {
  primaryIds: readonly string[];
  linkedIds: readonly string[];
  needLinked: boolean;
  lockedMap: ReadonlyMap<string, LockedResourceRow>;
  usedByRes: ReadonlyMap<string, ReadonlySet<number>>;
}): { primary: PickedSlot | null; linked: PickedSlot | null } {
  let primary: PickedSlot | null = null;
  for (const pid of input.primaryIds) {
    const row = input.lockedMap.get(pid);
    if (!row || row.status !== 'available') continue;
    const slot = findFirstFreeSlot(row.quantity, input.usedByRes.get(pid) ?? new Set());
    if (slot !== null) {
      primary = { id: pid, slot, ownerUserId: row.owner_user_id };
      break;
    }
  }
  let linked: PickedSlot | null = null;
  if (input.needLinked && primary) {
    for (const lid of input.linkedIds) {
      const row = input.lockedMap.get(lid);
      if (!row || row.status !== 'available') continue;
      const slot = findFirstFreeSlot(row.quantity, input.usedByRes.get(lid) ?? new Set());
      if (slot !== null) {
        linked = { id: lid, slot, ownerUserId: row.owner_user_id };
        break;
      }
    }
  }
  return { primary, linked };
}

/** Собирает outbox-payload события `resource.booking_created` для уведомлений и WS. */
export function buildBookingCreatedPayload(
  first: BookingWithRelations,
  options: {
    seriesId: string | null;
    occurrencesCount: number;
    approvalManagerUserIds?: string[];
  },
): ResourceBookingEventPayload {
  const childOwnerId = first.linkedChildBookings[0]?.resource.ownerUserId ?? null;
  return {
    bookingId: first.id,
    seriesId: options.seriesId,
    occurrencesCount: options.occurrencesCount,
    resourceId: first.resourceId,
    resourceName: first.resource.name,
    typeId: first.resource.typeId,
    holderUserId: first.holderUserId,
    createdById: first.createdById,
    resourceOwnerId: first.resource.ownerUserId,
    linkedResourceOwnerId: childOwnerId,
    ...(options.approvalManagerUserIds
      ? { approvalManagerUserIds: options.approvalManagerUserIds }
      : {}),
    title: first.title,
    startsAt: first.startsAt.toISOString(),
    endsAt: first.endsAt ? first.endsAt.toISOString() : null,
    status: first.status as ResourceBookingEventPayload['status'],
    hideDetails: first.hideDetails,
  };
}
