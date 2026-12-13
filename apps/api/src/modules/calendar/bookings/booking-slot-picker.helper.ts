import {
  expandRecurrence,
  type CreateResourceBookingBody,
  type ResourceBookingEventPayload,
} from '@nodus/contracts';

import type { LockedResourceRow } from '../resources/resources.repository.js';
import { findFirstFreeSlot } from './booking-conflict.helpers.js';
import type { BookingWithRelations } from './resource-bookings.repository.js';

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
