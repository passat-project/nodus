import { randomUUID } from 'node:crypto';
import {
  ErrorCode,
  type CustomFieldValue,
  type ResourceAccessActor,
  type UpdateResourceBookingBody,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import type { CalendarAccessService } from '../calendar-access.service.js';
import type { ResourceTypesRepository } from '../resource-types/resource-types.repository.js';
import type { LockedResourceRow, ResourcesRepository } from '../resources/resources.repository.js';
import { findFirstFreeSlot } from './booking-conflict.helpers.js';
import {
  recordBusySlot,
  usedSlotsForInterval,
  type BusyInterval,
} from './booking-slot-picker.helper.js';
import {
  activeChildOf,
  type BookingWithRelations,
  type ResourceBookingsRepository,
} from './resource-bookings.repository.js';

/** Намерение по связанному ресурсу при `PATCH /resources/bookings/:id`. */
export type UpdateLinkedIntent =
  { mode: 'keep' } | { mode: 'remove' } | { mode: 'set'; candidateIds: string[] };

/** План обновления одного вхождения серии в памяти до записи в БД. */
export interface PlannedBookingUpdate {
  item: BookingWithRelations;
  activeChild: ReturnType<typeof activeChildOf>;
  nextStart: Date;
  nextEnd: Date | null;
  primarySlot: number;
  linkedAction:
    | { kind: 'none' }
    | { kind: 'cancel'; childId: string }
    | { kind: 'update'; childId: string; resourceId: string; slot: number }
    | { kind: 'create'; resourceId: string; slot: number };
}

/** Определяет намерение по связанному ресурсу и валидирует права на связанный тип. */
export async function resolveUpdateLinkedIntent(input: {
  body: UpdateResourceBookingBody;
  targetType: { linkedResourceTypeId: string | null; linkedResourceOptional: boolean };
  actor: ResourceAccessActor;
  access: CalendarAccessService;
  typesRepo: ResourceTypesRepository;
  resourcesRepo: ResourcesRepository;
  tx: TransactionClient;
}): Promise<UpdateLinkedIntent> {
  const { body, targetType, actor, access, typesRepo, resourcesRepo, tx } = input;
  if (body.withLinked === undefined && body.linkedResourceId === undefined) {
    return { mode: 'keep' };
  }
  if (body.withLinked === false) {
    if (targetType.linkedResourceTypeId && !targetType.linkedResourceOptional) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Для этого типа ресурса обязателен связанный ресурс',
      );
    }
    return { mode: 'remove' };
  }
  if (!targetType.linkedResourceTypeId) {
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      'У этого типа ресурса не настроен связанный тип',
    );
  }
  const linkedType = await typesRepo.findById(targetType.linkedResourceTypeId, tx);
  if (!linkedType || linkedType.archivedAt !== null) {
    throw new DomainException(
      ErrorCode.RESOURCE_UNAVAILABLE,
      'Связанный тип ресурса не найден или находится в архиве',
    );
  }
  if (!access.viewerFor(linkedType.accessJson, actor).canBook) {
    throw new DomainException(
      ErrorCode.FORBIDDEN,
      'Нет прав на бронирование связанного типа ресурса',
    );
  }
  if (body.linkedResourceId) {
    const res = await resourcesRepo.findById(body.linkedResourceId, tx);
    if (!res || res.typeId !== linkedType.id) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Связанный ресурс не относится к связанному типу',
      );
    }
    if (res.status !== 'available') {
      throw new DomainException(ErrorCode.RESOURCE_UNAVAILABLE, 'Связанный ресурс недоступен');
    }
    return { mode: 'set', candidateIds: [res.id] };
  }
  const list = await resourcesRepo.findAll({ typeId: linkedType.id, status: 'available' }, tx);
  if (list.length === 0) {
    throw new DomainException(ErrorCode.RESOURCE_UNAVAILABLE, 'Нет доступных связанных ресурсов');
  }
  return { mode: 'set', candidateIds: list.map((r) => r.id) };
}

/** Раскладывает новые временные интервалы и слоты всех `targets` в памяти без N+1 запросов. */
export function planTargetsSlots(input: {
  targets: readonly BookingWithRelations[];
  current: BookingWithRelations;
  body: UpdateResourceBookingBody;
  scope: 'this' | 'following' | 'all';
  targetResId: string;
  allowOpenEnded: boolean;
  linkedIntent: UpdateLinkedIntent;
  lockedMap: ReadonlyMap<string, LockedResourceRow>;
  busyByRes: Map<string, BusyInterval[]>;
  onConflict: (startsAt: Date, endsAt: Date | null, resourceIds: string[]) => never;
}): PlannedBookingUpdate[] {
  const { targets, current, body, scope, targetResId, allowOpenEnded, linkedIntent, lockedMap } =
    input;
  const startDeltaMs =
    body.startsAt !== undefined ? Date.parse(body.startsAt) - current.startsAt.getTime() : 0;
  const newDurationMs =
    body.startsAt !== undefined && body.endsAt !== undefined && body.endsAt !== null
      ? Date.parse(body.endsAt) - Date.parse(body.startsAt)
      : body.endsAt !== undefined && body.endsAt !== null
        ? Date.parse(body.endsAt) - current.startsAt.getTime()
        : null;

  const targetRow = lockedMap.get(targetResId);
  if (!targetRow || targetRow.status !== 'available') {
    throw new DomainException(ErrorCode.RESOURCE_UNAVAILABLE, 'Ресурс временно недоступен');
  }

  const planned: PlannedBookingUpdate[] = [];
  for (const item of targets) {
    const nextStart =
      scope === 'this' && body.startsAt !== undefined
        ? new Date(body.startsAt)
        : new Date(item.startsAt.getTime() + startDeltaMs);
    let nextEnd: Date | null;
    if (body.endsAt === null) nextEnd = null;
    else if (scope === 'this' && body.endsAt !== undefined) nextEnd = new Date(body.endsAt);
    else if (newDurationMs !== null) nextEnd = new Date(nextStart.getTime() + newDurationMs);
    else if (item.endsAt) nextEnd = new Date(item.endsAt.getTime() + startDeltaMs);
    else nextEnd = null;

    if (nextEnd === null && !allowOpenEnded) {
      throw new DomainException(
        ErrorCode.RESOURCE_OPEN_ENDED_NOT_ALLOWED,
        'Бессрочная выдача запрещена для этого типа ресурса',
      );
    }
    if (nextEnd !== null && nextEnd <= nextStart) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Окончание должно быть позже начала');
    }

    const activeChild = activeChildOf(item);
    const linkedCandidates =
      linkedIntent.mode === 'set'
        ? linkedIntent.candidateIds
        : linkedIntent.mode === 'keep' && activeChild
          ? [activeChild.resourceId]
          : [];
    const checkIds = [targetResId, ...linkedCandidates];
    const used = usedSlotsForInterval(input.busyByRes, checkIds, nextStart, nextEnd);
    const primarySlot = findFirstFreeSlot(targetRow.quantity, used.get(targetResId) ?? new Set());
    if (primarySlot === null) {
      input.onConflict(nextStart, nextEnd, checkIds);
    }

    let linkedAction: PlannedBookingUpdate['linkedAction'] = { kind: 'none' };
    if (linkedIntent.mode === 'remove') {
      if (activeChild) linkedAction = { kind: 'cancel', childId: activeChild.id };
    } else if (linkedCandidates.length > 0) {
      let pickedId: string | null = null;
      let pickedSlot: number | null = null;
      // При `set` с «любой свободный» сперва предпочитаем текущего водителя, если он среди кандидатов и свободен.
      const ordered =
        activeChild && linkedCandidates.includes(activeChild.resourceId)
          ? [
              activeChild.resourceId,
              ...linkedCandidates.filter((id) => id !== activeChild.resourceId),
            ]
          : linkedCandidates;
      for (const cid of ordered) {
        const lRow = lockedMap.get(cid);
        if (!lRow || lRow.status !== 'available') continue;
        const slot = findFirstFreeSlot(lRow.quantity, used.get(cid) ?? new Set());
        if (slot !== null) {
          pickedId = cid;
          pickedSlot = slot;
          break;
        }
      }
      if (!pickedId || pickedSlot === null) {
        input.onConflict(nextStart, nextEnd, checkIds);
      }
      linkedAction = activeChild
        ? { kind: 'update', childId: activeChild.id, resourceId: pickedId, slot: pickedSlot }
        : { kind: 'create', resourceId: pickedId, slot: pickedSlot };
    }

    recordBusySlot(input.busyByRes, targetResId, nextStart, nextEnd, primarySlot);
    if (linkedAction.kind === 'update' || linkedAction.kind === 'create') {
      recordBusySlot(
        input.busyByRes,
        linkedAction.resourceId,
        nextStart,
        nextEnd,
        linkedAction.slot,
      );
    }
    planned.push({ item, activeChild, nextStart, nextEnd, primarySlot, linkedAction });
  }
  return planned;
}

/** Применяет запланированные правки в БД (2-фазный сдвиг слотов + лёгкие обновления без `BOOKING_INCLUDE`). */
export async function applyPlannedUpdates(input: {
  bookingsRepo: ResourceBookingsRepository;
  tx: TransactionClient;
  planned: readonly PlannedBookingUpdate[];
  targetResId: string;
  body: UpdateResourceBookingBody;
  preparedCf: Record<string, CustomFieldValue> | undefined;
}): Promise<void> {
  const { bookingsRepo, tx, planned, targetResId, body, preparedCf } = input;
  // Двухфазный сдвиг `slot_index + 1000` для серий или смены времени предотвращает `23P01` при сдвиге вперёд.
  const mutableIds: string[] = [];
  for (const p of planned) {
    mutableIds.push(p.item.id);
    if (p.linkedAction.kind === 'update') mutableIds.push(p.linkedAction.childId);
  }
  if (planned.length > 1) {
    await bookingsRepo.shiftSlotsTemporarily(mutableIds, tx);
  }

  const newChildren: Prisma.ResourceBookingCreateManyInput[] = [];
  for (const p of planned) {
    if (p.linkedAction.kind === 'cancel') {
      await bookingsRepo.updateBookingLight(p.linkedAction.childId, { status: 'cancelled' }, tx);
    }
    await bookingsRepo.updateBookingLight(
      p.item.id,
      {
        resourceId: targetResId,
        startsAt: p.nextStart,
        endsAt: p.nextEnd,
        slotIndex: p.primarySlot,
        ...(body.title !== undefined ? { title: body.title.trim() } : {}),
        ...(body.comment !== undefined ? { comment: body.comment } : {}),
        ...(body.hideDetails !== undefined ? { hideDetails: body.hideDetails } : {}),
        ...(preparedCf !== undefined
          ? { customFields: preparedCf as unknown as Prisma.InputJsonValue }
          : {}),
      },
      tx,
    );
    if (p.linkedAction.kind === 'update') {
      await bookingsRepo.updateBookingLight(
        p.linkedAction.childId,
        {
          resourceId: p.linkedAction.resourceId,
          startsAt: p.nextStart,
          endsAt: p.nextEnd,
          slotIndex: p.linkedAction.slot,
          ...(body.title !== undefined ? { title: body.title.trim() } : {}),
          ...(body.comment !== undefined ? { comment: body.comment } : {}),
          ...(body.hideDetails !== undefined ? { hideDetails: body.hideDetails } : {}),
        },
        tx,
      );
    } else if (p.linkedAction.kind === 'create') {
      newChildren.push({
        id: randomUUID(),
        resourceId: p.linkedAction.resourceId,
        seriesId: p.item.seriesId,
        linkedParentBookingId: p.item.id,
        holderUserId: p.item.holderUserId,
        createdById: p.item.createdById,
        title: body.title !== undefined ? body.title.trim() : p.item.title,
        comment: body.comment !== undefined ? body.comment : p.item.comment,
        startsAt: p.nextStart,
        endsAt: p.nextEnd,
        slotIndex: p.linkedAction.slot,
        status: p.item.status,
        hideDetails: body.hideDetails !== undefined ? body.hideDetails : p.item.hideDetails,
        customFields: {},
      });
    }
  }
  if (newChildren.length > 0) {
    await bookingsRepo.createManyBookings(newChildren, tx);
  }
}
