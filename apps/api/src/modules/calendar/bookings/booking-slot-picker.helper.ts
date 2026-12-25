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
import {
  activeChildOf,
  type BookingWithRelations,
  type ResourceBookingsRepository,
} from './resource-bookings.repository.js';

/** Занятый слот ресурса на полуоткрытом интервале `[startsAt, endsAt)`. */
export interface BusyInterval {
  startsAt: Date;
  endsAt: Date | null;
  slotIndex: number;
}

/** Выбранный свободный слот ресурса при создании/редактировании бронирования. */
export interface PickedSlot {
  id: string;
  slot: number;
  ownerUserId: string | null;
}

/** Запланированное вхождение бронирования для батчевой вставки в БД. */
export interface PlannedBookingOccurrence {
  occStart: Date;
  occEnd: Date | null;
  primary: PickedSlot;
  linked: PickedSlot | null;
  status: 'pending' | 'confirmed';
}

/** Проверяет пересечение двух полуоткрытых интервалов `[aStart, aEnd)` и `[bStart, bEnd)`. */
export function intervalsOverlap(
  aStart: Date,
  aEnd: Date | null,
  bStart: Date,
  bEnd: Date | null,
): boolean {
  const aS = aStart.getTime();
  const aE = aEnd ? aEnd.getTime() : Number.POSITIVE_INFINITY;
  const bS = bStart.getTime();
  const bE = bEnd ? bEnd.getTime() : Number.POSITIVE_INFINITY;
  return aS < bE && bS < aE;
}

/** Группирует занятые интервалы из БД по `resourceId` для раскладки серий в памяти. */
export function groupBusyByResource(
  rows: ReadonlyArray<{
    resourceId: string;
    startsAt: Date;
    endsAt: Date | null;
    slotIndex: number;
  }>,
): Map<string, BusyInterval[]> {
  const map = new Map<string, BusyInterval[]>();
  for (const row of rows) {
    const list = map.get(row.resourceId);
    const entry: BusyInterval = {
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      slotIndex: row.slotIndex,
    };
    if (list) list.push(entry);
    else map.set(row.resourceId, [entry]);
  }
  return map;
}

/** Собирает занятые слоты по каждому ресурсу на заданном интервале из карты `busyByRes`. */
export function usedSlotsForInterval(
  busyByRes: ReadonlyMap<string, readonly BusyInterval[]>,
  resourceIds: readonly string[],
  startsAt: Date,
  endsAt: Date | null,
): Map<string, Set<number>> {
  const used = new Map<string, Set<number>>();
  for (const resId of resourceIds) {
    const list = busyByRes.get(resId);
    if (!list || list.length === 0) continue;
    const set = new Set<number>();
    for (const item of list) {
      if (intervalsOverlap(startsAt, endsAt, item.startsAt, item.endsAt)) {
        set.add(item.slotIndex);
      }
    }
    if (set.size > 0) used.set(resId, set);
  }
  return used;
}

/** Добавляет только что зарезервированный интервал в карту `busyByRes` (защита от самопересечения серии). */
export function recordBusySlot(
  busyByRes: Map<string, BusyInterval[]>,
  resourceId: string,
  startsAt: Date,
  endsAt: Date | null,
  slotIndex: number,
): void {
  const list = busyByRes.get(resourceId);
  const entry: BusyInterval = { startsAt, endsAt, slotIndex };
  if (list) list.push(entry);
  else busyByRes.set(resourceId, [entry]);
}

/**
 * Сохраняет все вхождения бронирования (и серию + дочерние брони водителей) батчем через `createMany`,
 * устраняя N+1 внутри `FOR UPDATE`-транзакции (#470).
 */
export async function persistBookingBatch(
  repo: ResourceBookingsRepository,
  tx: TransactionClient,
  input: {
    body: CreateResourceBookingBody;
    userId: string;
    holderUserId: string;
    planned: readonly PlannedBookingOccurrence[];
    preparedFields: Record<string, CustomFieldValue>;
  },
): Promise<{
  firstParentId: string;
  seriesId: string | null;
  parentRows: Prisma.ResourceBookingCreateManyInput[];
}> {
  const first = input.planned[0]!;
  let seriesId: string | null = null;
  if (input.body.recurrence && first.occEnd) {
    seriesId = randomUUID();
    await repo.createSeries(
      {
        id: seriesId,
        resourceId: first.primary.id,
        linkedResourceId: first.linked?.id ?? null,
        holderUserId: input.holderUserId,
        createdById: input.userId,
        recurrenceJson: input.body.recurrence as unknown as Prisma.InputJsonValue,
        timezone: DEFAULT_CALENDAR_TIMEZONE,
        startsAt: first.occStart,
        durationMinutes: Math.max(
          1,
          Math.round((first.occEnd.getTime() - first.occStart.getTime()) / 60_000),
        ),
        untilAt: input.body.recurrence.until ? new Date(input.body.recurrence.until) : null,
      },
      tx,
    );
  }

  const trimmedTitle = input.body.title.trim();
  const comment = input.body.comment ?? null;
  const hideDetails = input.body.hideDetails ?? false;
  const cfJson = input.preparedFields as unknown as Prisma.InputJsonValue;

  const parentRows: Prisma.ResourceBookingCreateManyInput[] = [];
  const childRows: Prisma.ResourceBookingCreateManyInput[] = [];
  let firstParentId = '';

  for (const item of input.planned) {
    const parentId = randomUUID();
    if (!firstParentId) firstParentId = parentId;
    parentRows.push({
      id: parentId,
      resourceId: item.primary.id,
      seriesId,
      holderUserId: input.holderUserId,
      createdById: input.userId,
      title: trimmedTitle,
      comment,
      startsAt: item.occStart,
      endsAt: item.occEnd,
      slotIndex: item.primary.slot,
      status: item.status,
      hideDetails,
      customFields: cfJson,
    });
    if (item.linked) {
      childRows.push({
        id: randomUUID(),
        resourceId: item.linked.id,
        seriesId,
        linkedParentBookingId: parentId,
        holderUserId: input.holderUserId,
        createdById: input.userId,
        title: trimmedTitle,
        comment,
        startsAt: item.occStart,
        endsAt: item.occEnd,
        slotIndex: item.linked.slot,
        status: item.status,
        hideDetails,
        customFields: {},
      });
    }
  }

  await repo.createManyBookings(parentRows, tx);
  if (childRows.length > 0) {
    await repo.createManyBookings(childRows, tx);
  }
  return { firstParentId, seriesId, parentRows };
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
    approvalRequested?: boolean;
  },
): ResourceBookingEventPayload {
  const childOwnerId = activeChildOf(first)?.resource.ownerUserId ?? null;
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
    ...(options.approvalManagerUserIds !== undefined
      ? { approvalManagerUserIds: options.approvalManagerUserIds }
      : {}),
    ...(options.approvalRequested ? { approvalRequested: true } : {}),
    title: first.title,
    startsAt: first.startsAt.toISOString(),
    endsAt: first.endsAt ? first.endsAt.toISOString() : null,
    status: first.status as ResourceBookingEventPayload['status'],
    hideDetails: first.hideDetails,
  };
}
