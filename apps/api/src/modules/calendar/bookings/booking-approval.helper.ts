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
import type { PlannedBookingUpdate } from './resource-booking-update.helper.js';

/** Метаданные типа ресурса, необходимые для вычисления получателей согласования. */
export interface ApprovalTypeMeta {
  requiresApproval: boolean;
  accessJson: unknown;
}

/**
 * Вычисляет активных получателей уведомления о согласовании для одной `pending`-брони:
 * - если согласования требует один контур — активный `ownerUserId` этого контура, иначе менеджеры типа;
 * - если оба контура (`main` и активный `linked`) требуют согласования — пересечение всех правомочных
 *   (менеджеры типа ∪ активный владелец каждого контура); пустое пересечение возвращает `[]`
 *   для штатного fallback на держателей `calendar.manage_all`.
 */
export async function resolvePendingApprovalManagers(input: {
  first: BookingWithRelations;
  type: ApprovalTypeMeta;
  linkedType: ApprovalTypeMeta | null;
  access: CalendarAccessService;
  tx: TransactionClient;
}): Promise<string[] | undefined> {
  if (input.first.status !== 'pending') return undefined;
  const activeChild = activeChildOf(input.first);
  const effectiveLinkedType = activeChild ? (activeChild.resource.type ?? input.linkedType) : null;
  const mainNeeds = input.type.requiresApproval;
  const linkedNeeds = Boolean(activeChild && effectiveLinkedType?.requiresApproval);
  if (!mainNeeds && !linkedNeeds) return [];

  const mainOwner = input.first.resource.ownerUserId;
  const childOwner = activeChild?.resource.ownerUserId ?? null;
  const ownerCandidates = [mainNeeds ? mainOwner : null, linkedNeeds ? childOwner : null].filter(
    (v): v is string => Boolean(v),
  );
  const activeOwners = new Set(
    ownerCandidates.length > 0
      ? await input.access.filterActiveUserIds(ownerCandidates, input.tx)
      : [],
  );

  if (mainNeeds && linkedNeeds && effectiveLinkedType) {
    const [mainManagers, linkedManagers] = await Promise.all([
      input.access.resolveApprovalManagerUserIds(input.type.accessJson, input.tx),
      input.access.resolveApprovalManagerUserIds(effectiveLinkedType.accessJson, input.tx),
    ]);
    const mainEligible = new Set(mainManagers);
    if (mainOwner && activeOwners.has(mainOwner)) mainEligible.add(mainOwner);
    const linkedEligible = new Set(linkedManagers);
    if (childOwner && activeOwners.has(childOwner)) linkedEligible.add(childOwner);
    return [...mainEligible].filter((uid) => linkedEligible.has(uid));
  }

  if (mainNeeds) {
    if (mainOwner && activeOwners.has(mainOwner)) return [mainOwner];
    return input.access.resolveApprovalManagerUserIds(input.type.accessJson, input.tx);
  }
  if (childOwner && activeOwners.has(childOwner)) return [childOwner];
  return effectiveLinkedType
    ? input.access.resolveApprovalManagerUserIds(effectiveLinkedType.accessJson, input.tx)
    : [];
}

/**
 * Собирает объединённый список получателей согласования по всем `pending`-вхождениям серии
 * (`any_in_type` может иметь разных владельцев ресурсов или fallback на `calendar.manage_all`).
 */
export async function resolvePendingApprovalManagersForMany(input: {
  rows: readonly BookingWithRelations[];
  type: ApprovalTypeMeta;
  linkedType: ApprovalTypeMeta | null;
  access: CalendarAccessService;
  tx: TransactionClient;
}): Promise<string[] | undefined> {
  const pendingRows = input.rows.filter((r) => r.status === 'pending');
  if (pendingRows.length === 0) return undefined;
  const recipients = new Set<string>();
  let needsManageAllFallback = false;
  for (const row of pendingRows) {
    const rowManagers = await resolvePendingApprovalManagers({
      first: row,
      type: input.type,
      linkedType: input.linkedType,
      access: input.access,
      tx: input.tx,
    });
    if (rowManagers && rowManagers.length > 0) {
      for (const uid of rowManagers) recipients.add(uid);
    } else {
      needsManageAllFallback = true;
    }
  }
  if (needsManageAllFallback && recipients.size > 0) {
    for (const uid of await input.access.resolveManageAllUserIds(input.tx)) {
      recipients.add(uid);
    }
  }
  return [...recipients];
}

/** Собирает владельцев снятых или заменённых связанных ресурсов до применения `PATCH`. */
export function collectRemovedLinkedOwnerIds(
  planned: readonly PlannedBookingUpdate[],
  remainingActiveChildOwnerIds: ReadonlySet<string>,
): string[] {
  const removed = new Set<string>();
  for (const p of planned) {
    const prevOwner = p.activeChild?.resource.ownerUserId ?? null;
    if (!prevOwner) continue;
    const isCancelled = p.linkedAction.kind === 'cancel';
    const isReplaced =
      p.linkedAction.kind === 'update' && p.linkedAction.resourceId !== p.activeChild?.resourceId;
    if ((isCancelled || isReplaced) && !remainingActiveChildOwnerIds.has(prevOwner)) {
      removed.add(prevOwner);
    }
  }
  return [...removed];
}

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

/** Загружает указанные `pending`-вхождения серии и вычисляет общий список получателей согласования. */
export async function resolveApprovalManagersForBookingIds(input: {
  pendingIds: readonly string[];
  firstRow: BookingWithRelations;
  firstRowId?: string;
  bookingsRepo: {
    findById(id: string, tx?: TransactionClient): Promise<BookingWithRelations | null>;
    findByIds?(ids: readonly string[], tx?: TransactionClient): Promise<BookingWithRelations[]>;
  };
  type: ApprovalTypeMeta;
  linkedType: ApprovalTypeMeta | null;
  access: CalendarAccessService;
  tx: TransactionClient;
}): Promise<string[] | undefined> {
  if (input.pendingIds.length === 0) return undefined;
  const firstId = input.firstRowId ?? input.firstRow.id;
  let pendingRows: BookingWithRelations[];
  if (input.pendingIds.length === 1 && input.pendingIds[0] === firstId) {
    pendingRows = [input.firstRow];
  } else if (typeof input.bookingsRepo.findByIds === 'function') {
    pendingRows = await input.bookingsRepo.findByIds(input.pendingIds, input.tx);
  } else {
    const loaded = await Promise.all(
      input.pendingIds.map((pid) => input.bookingsRepo.findById(pid, input.tx)),
    );
    pendingRows = loaded.filter((row): row is BookingWithRelations => Boolean(row));
  }
  return resolvePendingApprovalManagersForMany({
    rows: pendingRows,
    type: input.type,
    linkedType: input.linkedType,
    access: input.access,
    tx: input.tx,
  });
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
  if (typeof typesRepo.lockByIdsForShare === 'function') {
    await typesRepo.lockByIdsForShare(typeLockIds, tx);
  }
  const targetType = await typesRepo.findById(initial.resource.typeId, tx);
  if (!targetType || targetType.archivedAt !== null) {
    throw new DomainException(ErrorCode.NOT_FOUND, 'Тип ресурса не найден или в архиве');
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

/** Вычисляет снятых/заменённых владельцев дочерних ресурсов после применения `planned`. */
export function collectRemovedOwnersAfterUpdate(
  planned: readonly PlannedBookingUpdate[],
  fresh: BookingWithRelations,
  lockedMap: ReadonlyMap<string, { owner_user_id: string | null }>,
): string[] {
  const remaining = new Set<string>();
  const freshChildOwner = activeChildOf(fresh)?.resource.ownerUserId;
  if (freshChildOwner) remaining.add(freshChildOwner);
  for (const p of planned) {
    if (p.linkedAction.kind === 'create' || p.linkedAction.kind === 'update') {
      const owner = lockedMap.get(p.linkedAction.resourceId)?.owner_user_id;
      if (owner) remaining.add(owner);
    }
  }
  return collectRemovedLinkedOwnerIds(planned, remaining);
}
