import {
  ErrorCode,
  type ResourceAccessActor,
  type ResourceTypeViewerAccess,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { CalendarAccessService } from '../calendar-access.service.js';
import { lockResourcesAndMeetingEventsTx } from '../meetings/meeting-resources-detach.helper.js';
import type { MeetingResourcesSyncService } from '../meetings/meeting-resources-sync.service.js';
import { serializationRetryError } from '../meetings/meetings-write.helpers.js';
import type { ResourceTypesRepository } from '../resource-types/resource-types.repository.js';
import type { ResourcesRepository } from '../resources/resources.repository.js';
import { activeChildOf, type BookingWithRelations } from './booking-include.js';

/** Проверяет, появились ли после перечитывания строк незаблокированные ID ресурсов/броней/встреч. */
export function hasUnlockedBookingTargets(input: {
  lockedResourceIds: ReadonlySet<string>;
  lockedBookingIds: ReadonlySet<string>;
  lockedEventIds?: ReadonlySet<string>;
  targets: readonly BookingWithRelations[];
}): boolean {
  for (const item of input.targets) {
    if (!input.lockedBookingIds.has(item.id)) return true;
    if (!input.lockedResourceIds.has(item.resourceId)) return true;
    if (input.lockedEventIds && item.eventId && !input.lockedEventIds.has(item.eventId)) {
      return true;
    }
    const child = activeChildOf(item);
    if (child) {
      if (!input.lockedBookingIds.has(child.id)) return true;
      if (!input.lockedResourceIds.has(child.resourceId)) return true;
    }
  }
  return false;
}

/** Блокирует ресурсы, встречу и одиночную бронь (с дочерней) в каноническом порядке с retry при расширении набора. */
export async function lockSingleBookingTx(input: {
  tx: TransactionClient;
  id: string;
  bookingsRepo: {
    findById(id: string, tx?: TransactionClient): Promise<BookingWithRelations | null>;
    lockBookingsForUpdate(ids: readonly string[], tx: TransactionClient): Promise<unknown>;
  };
  resourcesRepo: ResourcesRepository;
  meetingResourcesSync?: MeetingResourcesSyncService;
}): Promise<BookingWithRelations> {
  const initial = await input.bookingsRepo.findById(input.id, input.tx);
  if (!initial) throw new DomainException(ErrorCode.NOT_FOUND, 'Бронирование не найдено');
  const initialChild = activeChildOf(initial);
  const locked = await lockResourcesAndMeetingEventsTx(
    input.tx,
    [initial],
    input.resourcesRepo,
    input.meetingResourcesSync,
  );
  const bookingLockIds = initialChild ? [initial.id, initialChild.id] : [initial.id];
  await input.bookingsRepo.lockBookingsForUpdate(bookingLockIds, input.tx);
  const current = await input.bookingsRepo.findById(input.id, input.tx);
  if (!current) throw new DomainException(ErrorCode.NOT_FOUND, 'Бронирование не найдено');
  if (
    hasUnlockedBookingTargets({
      lockedResourceIds: locked.resourceIds,
      lockedEventIds: locked.eventIds,
      lockedBookingIds: new Set(bookingLockIds),
      targets: [current],
    })
  ) {
    throw serializationRetryError();
  }
  return current;
}

/** Проверяет целевой ресурс, берёт `FOR SHARE` на типы и проверяет права переноса ресурса при `PATCH`. */
export async function lockAndValidateUpdateTypeTx(input: {
  tx: TransactionClient;
  initial: BookingWithRelations;
  explicitResourceId: string | undefined;
  actor: ResourceAccessActor;
  access: CalendarAccessService;
  resourcesRepo: ResourcesRepository;
  typesRepo: ResourceTypesRepository;
}): Promise<{
  targetType: NonNullable<Awaited<ReturnType<ResourceTypesRepository['findById']>>>;
  targetViewer: ResourceTypeViewerAccess;
}> {
  const { tx, initial, explicitResourceId, actor, access, resourcesRepo, typesRepo } = input;
  if (explicitResourceId) {
    const targetRes = await resourcesRepo.findById(explicitResourceId, tx);
    if (!targetRes) throw new DomainException(ErrorCode.NOT_FOUND, 'Ресурс не найден');
    if (targetRes.typeId !== initial.resource.typeId) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Нельзя перенести бронирование на ресурс другого типа',
      );
    }
  }
  const preType = await typesRepo.findById(initial.resource.typeId, tx);
  if (!preType || preType.archivedAt !== null) {
    throw new DomainException(ErrorCode.NOT_FOUND, 'Тип ресурса не найден или в архиве');
  }
  const typeLockIds = [
    preType.id,
    ...(preType.linkedResourceTypeId ? [preType.linkedResourceTypeId] : []),
  ];
  let lockedTypeSet: Set<string> | null = null;
  if (typeof typesRepo.lockByIdsForShare === 'function') {
    await typesRepo.lockByIdsForShare(typeLockIds, tx);
    lockedTypeSet = new Set(typeLockIds);
  }
  const targetType = await typesRepo.findById(initial.resource.typeId, tx);
  if (!targetType || targetType.archivedAt !== null) {
    throw new DomainException(ErrorCode.NOT_FOUND, 'Тип ресурса не найден или в архиве');
  }
  if (
    lockedTypeSet &&
    targetType.linkedResourceTypeId &&
    !lockedTypeSet.has(targetType.linkedResourceTypeId)
  ) {
    throw serializationRetryError();
  }
  const targetViewer = access.viewerFor(targetType.accessJson, actor);
  if (explicitResourceId && explicitResourceId !== initial.resourceId) {
    const canMoveOwn =
      targetViewer.canBook || targetViewer.canManageResources || actor.canManageAll;
    const canMoveForeign = targetViewer.canManageResources || actor.canManageAll;
    if (!canMoveOwn || (initial.holderUserId !== actor.userId && !canMoveForeign)) {
      throw new DomainException(ErrorCode.FORBIDDEN, 'Нет прав на перенос брони на этот ресурс');
    }
  }
  return { targetType, targetViewer };
}

/** Извлекает контекст конфликта слотов при создании брони (для 409 `conflicts` вне tx). */
export function extractCreateConflictContext(
  err: unknown,
  fallback: {
    startsAt: Date;
    endsAt: Date | null;
    primaryIds: string[];
    linkedIds: string[];
  } | null,
  isSignal: (e: unknown) => e is {
    conflictStartsAt: Date;
    conflictEndsAt: Date | null;
    candidateIds: string[];
    linkedIds: string[];
  },
  isExclusion: (e: unknown) => boolean,
) {
  if (isSignal(err)) {
    return {
      startsAt: err.conflictStartsAt,
      endsAt: err.conflictEndsAt,
      primaryIds: err.candidateIds,
      linkedIds: err.linkedIds,
    };
  }
  return isExclusion(err) ? fallback : null;
}
