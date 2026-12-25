import { ErrorCode, RESOURCE_EVENTS, type Resource, type UserRef } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { Resource as PrismaResource } from '../../../generated/prisma/client.js';
import { repackIntervals } from '../bookings/booking-conflict.helpers.js';
import type { MeetingResourcesSyncService } from '../meetings/meeting-resources-sync.service.js';
import type { CalendarRemindersService } from '../reminders/calendar-reminders.service.js';
import type { ResourcesRepository } from './resources.repository.js';

/** Переупаковывает активные и пересекающиеся прошлые слоты при уменьшении `quantity` ресурса. */
export async function repackResourceCapacityTx(
  repo: ResourcesRepository,
  tx: TransactionClient,
  id: string,
  nextQuantity: number,
): Promise<void> {
  const now = new Date();
  const activeFuture = await repo.findActiveFutureBookings(id, now, tx);
  const { requiredLanes, assignments } = repackIntervals(activeFuture);
  if (requiredLanes > nextQuantity) {
    throw new DomainException(
      ErrorCode.RESOURCE_CAPACITY_IN_USE,
      'Нельзя уменьшить количество: в пике одновременно занято больше единиц',
      { requiredLanes, requestedQuantity: nextQuantity },
    );
  }
  const maxSlot = await repo.findMaxActiveSlotIndex(id, tx);
  const pastOffset = Math.max(maxSlot + 1, nextQuantity);
  const pastAssignments: Array<{ id: string; slotIndex: number }> = [];
  if (activeFuture.length > 0) {
    const pastOverlapping = await repo.findOverlappingPastBookings(
      id,
      activeFuture[0]!.startsAt,
      now,
      tx,
    );
    for (const past of pastOverlapping) {
      if (past.slotIndex < nextQuantity) {
        pastAssignments.push({ id: past.id, slotIndex: pastOffset + past.slotIndex });
      }
    }
  }
  await repo.applySlotRepack([...pastAssignments, ...assignments], tx, maxSlot);
}

/** Преобразует запись Prisma в DTO `Resource` с `owner`, `availableNow` и `canManage`. */
export function mapResourceToDto(
  row: PrismaResource,
  owner: UserRef | null,
  activeBookingsCount: number,
  canManage: boolean,
): Resource {
  return {
    id: row.id,
    typeId: row.typeId,
    name: row.name,
    subtitle: row.subtitle,
    description: row.description,
    color: row.color,
    quantity: row.quantity,
    ownerUserId: row.ownerUserId,
    owner,
    status: row.status as Resource['status'],
    statusReason: row.statusReason,
    unavailableUntil: row.unavailableUntil ? row.unavailableUntil.toISOString() : null,
    archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
    sortOrder: row.sortOrder,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    activeBookingsCount,
    availableNow: Math.max(0, row.quantity - activeBookingsCount),
    canManage,
  };
}

/** Тип строки, возвращаемой `ResourcesRepository.findActiveFutureBookings`. */
export type ActiveFutureBookingRow = Awaited<
  ReturnType<ResourcesRepository['findActiveFutureBookings']>
>[number];

/** Собирает все смежные `resourceId` (архивируемый + родители + дочерние брони) для единого `FOR UPDATE`. */
export function collectArchiveResourceLockIds(
  resourceId: string,
  activeFuture: readonly ActiveFutureBookingRow[],
): string[] {
  const ids = new Set<string>([resourceId]);
  for (const row of activeFuture) {
    if (row.linkedParentBooking?.resourceId) ids.add(row.linkedParentBooking.resourceId);
    for (const child of row.linkedChildBookings) {
      if (child.resourceId) ids.add(child.resourceId);
    }
  }
  return [...ids].sort();
}

/** Группирует массив элементов по ключу (сохраняя порядок первого вхождения). */
function groupByKey<T>(items: readonly T[], keyOf: (item: T) => string): T[][] {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const list = map.get(key) ?? [];
    list.push(item);
    map.set(key, list);
  }
  return [...map.values()];
}

/**
 * Отменяет активные/будущие брони архивируемого ресурса и эмитит агрегированные события
 * по сериям (1 событие на серию/одиночную бронь вместо шторма по каждому вхождению, #470).
 * Для дочерних броней (например, архивация водителя):
 * - если связанный ресурс обязателен (`linkedResourceOptional === false`) — отменяет и родителя;
 * - если опционален — снимает дочернюю бронь и эмитит `BOOKING_UPDATED` по родителю.
 */
export async function cancelAndEmitResourceArchiveBookings(input: {
  repo: ResourcesRepository;
  events: EventBus;
  tx: TransactionClient;
  existing: PrismaResource;
  activeFuture: readonly ActiveFutureBookingRow[];
  actorId: string;
  meetingResourcesSync?: MeetingResourcesSyncService;
  reminders?: CalendarRemindersService;
}): Promise<void> {
  const { repo, events, tx, existing, activeFuture, actorId, meetingResourcesSync, reminders } =
    input;
  if (activeFuture.length === 0) return;

  const directParents = activeFuture.filter((b) => b.linkedParentBookingId === null);
  const childRows = activeFuture.filter((b) => b.linkedParentBookingId !== null);

  const mandatoryParents: NonNullable<ActiveFutureBookingRow['linkedParentBooking']>[] = [];
  const optionalParents: NonNullable<ActiveFutureBookingRow['linkedParentBooking']>[] = [];
  for (const child of childRows) {
    const parent = child.linkedParentBooking;
    if (!parent || (parent.status !== 'pending' && parent.status !== 'confirmed')) continue;
    if (parent.resource.type.linkedResourceOptional === false) {
      mandatoryParents.push(parent);
    } else {
      optionalParents.push(parent);
    }
  }

  // Блокируем связанные `calendar_events` ДО обновления `resource_bookings` (порядок локов Р3).
  const detachedMeetingBookings = [
    ...directParents
      .filter((b) => Boolean(b.eventId))
      .map((b) => ({
        eventId: b.eventId,
        resourceId: existing.id,
        eventOccurrenceStart: b.eventOccurrenceStart,
        startsAt: b.startsAt,
        resource: { name: existing.name },
      })),
    ...mandatoryParents
      .filter((p) => Boolean(p.eventId))
      .map((p) => ({
        eventId: p.eventId,
        resourceId: p.resourceId,
        eventOccurrenceStart: p.eventOccurrenceStart,
        startsAt: p.startsAt,
        resource: { name: p.resource.name },
      })),
  ];
  const optionalEventBookings = optionalParents.filter((p) => Boolean(p.eventId));
  const affectedEventIds = [
    ...new Set(
      [...detachedMeetingBookings, ...optionalEventBookings]
        .map((b) => b.eventId)
        .filter((eid): eid is string => Boolean(eid)),
    ),
  ];
  if (affectedEventIds.length > 0) {
    await meetingResourcesSync?.lockMeetingEventsForBookingsTx(tx, affectedEventIds);
  }

  const cancelIds = [...activeFuture.map((b) => b.id), ...mandatoryParents.map((p) => p.id)];
  const autoConfirmIds = optionalParents
    .filter((p) => p.status === 'pending' && p.resource.type.requiresApproval === false)
    .map((p) => p.id);
  const allBookingLockIds = [
    ...cancelIds,
    ...directParents.flatMap((d) => d.linkedChildBookings.map((c) => c.id)),
    ...optionalParents.map((p) => p.id),
  ];
  if (typeof repo.lockBookingsForUpdate === 'function') {
    await repo.lockBookingsForUpdate(allBookingLockIds, tx);
  }
  await repo.cancelBookingsWithChildren(cancelIds, tx);
  if (autoConfirmIds.length > 0 && typeof repo.confirmPendingBookingsByIds === 'function') {
    await repo.confirmPendingBookingsByIds(autoConfirmIds, tx);
  }
  await reminders?.cancelForBookingsTx(tx, cancelIds);
  if (detachedMeetingBookings.length > 0) {
    await meetingResourcesSync?.handleBookingsDetachedTx(
      tx,
      detachedMeetingBookings,
      actorId,
      'Ресурс перенесён в архив',
    );
  }
  if (optionalEventBookings.length > 0) {
    await meetingResourcesSync?.handleLinkedResourceDetachedTx?.(
      tx,
      existing.id,
      optionalEventBookings,
      actorId,
      true,
    );
  }

  // 1. Агрегированные события отмены по прямым родительским броням архивируемого ресурса.
  for (const group of groupByKey(directParents, (b) => b.seriesId ?? b.id)) {
    const first = group[0]!;
    await events.emit(
      tx,
      RESOURCE_EVENTS.BOOKING_CANCELLED,
      {
        bookingId: first.id,
        seriesId: first.seriesId,
        occurrencesCount: group.length,
        resourceId: existing.id,
        resourceName: existing.name,
        typeId: existing.typeId,
        holderUserId: first.holderUserId,
        createdById: first.createdById,
        resourceOwnerId: existing.ownerUserId,
        linkedResourceOwnerId: first.linkedChildBookings[0]?.resource.ownerUserId ?? null,
        title: first.title,
        startsAt: first.startsAt.toISOString(),
        endsAt: first.endsAt ? first.endsAt.toISOString() : null,
        status: 'cancelled',
        cancelledById: actorId,
        hideDetails: first.hideDetails,
      },
      { actorId, aggregateType: 'resource_booking', aggregateId: first.id },
    );
  }

  // 2. Агрегированные отмены родительских броней с обязательным связанным ресурсом (раздельно по ресурсам в any_in_type).
  for (const group of groupByKey(
    mandatoryParents,
    (p) => `${p.seriesId ?? p.id}:${p.resourceId}`,
  )) {
    const first = group[0]!;
    await events.emit(
      tx,
      RESOURCE_EVENTS.BOOKING_CANCELLED,
      {
        bookingId: first.id,
        seriesId: first.seriesId,
        occurrencesCount: group.length,
        resourceId: first.resourceId,
        resourceName: first.resource.name,
        typeId: first.resource.typeId,
        holderUserId: first.holderUserId,
        createdById: first.createdById,
        resourceOwnerId: first.resource.ownerUserId,
        linkedResourceOwnerId: existing.ownerUserId,
        title: first.title,
        startsAt: first.startsAt.toISOString(),
        endsAt: first.endsAt ? first.endsAt.toISOString() : null,
        status: 'cancelled',
        cancelledById: actorId,
        hideDetails: first.hideDetails,
      },
      { actorId, aggregateType: 'resource_booking', aggregateId: first.id },
    );
  }

  // 3. Уведомление держателям родительских броней с опциональным связанным ресурсом о снятии ресурса.
  const autoConfirmSet = new Set(autoConfirmIds);
  for (const group of groupByKey(optionalParents, (p) => `${p.seriesId ?? p.id}:${p.resourceId}`)) {
    const first = group[0]!;
    const effectiveStatus = autoConfirmSet.has(first.id) ? 'confirmed' : first.status;
    await events.emit(
      tx,
      RESOURCE_EVENTS.BOOKING_UPDATED,
      {
        bookingId: first.id,
        seriesId: first.seriesId,
        occurrencesCount: group.length,
        resourceId: first.resourceId,
        resourceName: first.resource.name,
        typeId: first.resource.typeId,
        holderUserId: first.holderUserId,
        createdById: first.createdById,
        resourceOwnerId: first.resource.ownerUserId,
        linkedResourceOwnerId: existing.ownerUserId,
        title: first.title,
        startsAt: first.startsAt.toISOString(),
        endsAt: first.endsAt ? first.endsAt.toISOString() : null,
        status: effectiveStatus,
        hideDetails: first.hideDetails,
      },
      { actorId, aggregateType: 'resource_booking', aggregateId: first.id },
    );
  }
}
