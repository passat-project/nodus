import {
  ErrorCode,
  type ResourceAccessActor,
  type ResourceTypeViewerAccess,
  type UpdateResourceBookingBody,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { CalendarAccessService } from '../calendar-access.service.js';
import type { ResourceTypesRepository } from '../resource-types/resource-types.repository.js';
import type { LockedResourceRow, ResourcesRepository } from '../resources/resources.repository.js';
import { findFirstFreeSlot } from './booking-conflict.helpers.js';
import { resolveInitialBookingStatus } from './booking-events.helper.js';
import {
  recordBusySlot,
  usedSlotsForInterval,
  type BusyInterval,
} from './booking-slot-picker.helper.js';
import { activeChildOf, type BookingWithRelations } from './resource-bookings.repository.js';

/** Добавляет в `resLockIds` ресурсы всех `rows` и их активных дочерних броней; возвращает true, если добавились новые. */
export function collectTargetResourceIds(
  rows: readonly BookingWithRelations[],
  resLockIds: Set<string>,
): boolean {
  let added = false;
  for (const item of rows) {
    if (!resLockIds.has(item.resourceId)) {
      resLockIds.add(item.resourceId);
      added = true;
    }
    const c = activeChildOf(item);
    if (c && !resLockIds.has(c.resourceId)) {
      resLockIds.add(c.resourceId);
      added = true;
    }
  }
  return added;
}

/** Минимальные метаданные связанного типа для пересчёта `requiresApproval` при `PATCH`. */
export interface LinkedTypeMeta {
  id: string;
  requiresApproval: boolean;
  accessJson: unknown;
}

/** Намерение по связанному ресурсу при `PATCH /resources/bookings/:id`. */
export type UpdateLinkedIntent =
  | {
      mode: 'keep';
      linkedType: LinkedTypeMeta | null;
      linkedViewer: ResourceTypeViewerAccess | null;
    }
  | { mode: 'remove'; linkedType: null; linkedViewer: null }
  | {
      mode: 'set';
      candidateIds: string[];
      linkedType: LinkedTypeMeta;
      linkedViewer: ResourceTypeViewerAccess;
    };

/** План обновления одного вхождения серии в памяти до батчевой записи в БД. */
export interface PlannedBookingUpdate {
  item: BookingWithRelations;
  activeChild: ReturnType<typeof activeChildOf>;
  resourceId: string;
  nextStart: Date;
  nextEnd: Date | null;
  primarySlot: number;
  nextStatus: 'pending' | 'confirmed';
  resetDecision: boolean;
  linkedAction:
    | { kind: 'none' }
    | { kind: 'cancel'; childId: string }
    | { kind: 'update'; childId: string; resourceId: string; slot: number }
    | { kind: 'create'; resourceId: string; slot: number };
}

/** Определяет намерение по связанному ресурсу, права и метаданные связанного типа. */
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
    if (!targetType.linkedResourceTypeId) {
      return { mode: 'keep', linkedType: null, linkedViewer: null };
    }
    const existingLinked = await typesRepo.findById(targetType.linkedResourceTypeId, tx);
    return {
      mode: 'keep',
      linkedType: existingLinked,
      linkedViewer: existingLinked ? access.viewerFor(existingLinked.accessJson, actor) : null,
    };
  }
  if (body.withLinked === false) {
    if (targetType.linkedResourceTypeId && !targetType.linkedResourceOptional) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Для этого типа ресурса обязателен связанный ресурс',
      );
    }
    return { mode: 'remove', linkedType: null, linkedViewer: null };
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
  const linkedViewer = access.viewerFor(linkedType.accessJson, actor);
  if (!linkedViewer.canBook) {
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
    return { mode: 'set', candidateIds: [res.id], linkedType, linkedViewer };
  }
  const list = await resourcesRepo.findAll({ typeId: linkedType.id, status: 'available' }, tx);
  if (list.length === 0) {
    throw new DomainException(ErrorCode.RESOURCE_UNAVAILABLE, 'Нет доступных связанных ресурсов');
  }
  return { mode: 'set', candidateIds: list.map((r) => r.id), linkedType, linkedViewer };
}

/** Раскладывает интервалы, слоты и статус согласования каждого вхождения в памяти. */
export function planTargetsSlots(input: {
  targets: readonly BookingWithRelations[];
  current: BookingWithRelations;
  body: UpdateResourceBookingBody;
  scope: 'this' | 'following' | 'all';
  explicitResourceId: string | undefined;
  targetType: { allowOpenEnded: boolean; requiresApproval: boolean };
  targetViewer: ResourceTypeViewerAccess;
  actor: ResourceAccessActor;
  access: CalendarAccessService;
  linkedIntent: UpdateLinkedIntent;
  lockedMap: ReadonlyMap<string, LockedResourceRow>;
  busyByRes: Map<string, BusyInterval[]>;
  onConflict: (startsAt: Date, endsAt: Date | null, resourceIds: string[]) => never;
}): PlannedBookingUpdate[] {
  const { targets, current, body, scope, explicitResourceId, targetType, linkedIntent, lockedMap } =
    input;
  const startDeltaMs =
    body.startsAt !== undefined ? Date.parse(body.startsAt) - current.startsAt.getTime() : 0;
  const newDurationMs =
    body.startsAt !== undefined && body.endsAt !== undefined && body.endsAt !== null
      ? Date.parse(body.endsAt) - Date.parse(body.startsAt)
      : body.endsAt !== undefined && body.endsAt !== null
        ? Date.parse(body.endsAt) - current.startsAt.getTime()
        : null;

  const planned: PlannedBookingUpdate[] = [];
  for (const item of targets) {
    // Без явного `body.resourceId` сохраняем собственный ресурс каждого вхождения серии (`any_in_type`).
    const itemResId = explicitResourceId ?? item.resourceId;
    const itemRow = lockedMap.get(itemResId);
    if (!itemRow || itemRow.status !== 'available') {
      throw new DomainException(ErrorCode.RESOURCE_UNAVAILABLE, 'Ресурс временно недоступен');
    }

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

    if (nextEnd === null && item.seriesId !== null) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Бессрочную выдачу нельзя сделать повторяющейся',
      );
    }
    if (nextEnd === null && !targetType.allowOpenEnded) {
      throw new DomainException(
        ErrorCode.RESOURCE_OPEN_ENDED_NOT_ALLOWED,
        'Бессрочная выдача запрещена для этого типа ресурса',
      );
    }
    if (nextEnd !== null && nextEnd <= nextStart) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Окончание должно быть позже начала');
    }

    const timeChanged =
      nextStart.getTime() !== item.startsAt.getTime() ||
      (nextEnd?.getTime() ?? null) !== (item.endsAt?.getTime() ?? null);
    if (
      timeChanged &&
      !input.targetViewer.canBook &&
      !input.targetViewer.canManageResources &&
      !input.actor.canManageAll &&
      itemRow.owner_user_id !== input.actor.userId
    ) {
      throw new DomainException(ErrorCode.FORBIDDEN, 'Нет прав на изменение времени бронирования');
    }

    const activeChild = activeChildOf(item);
    const linkedCandidates =
      linkedIntent.mode === 'set'
        ? linkedIntent.candidateIds
        : linkedIntent.mode === 'keep' && activeChild
          ? [activeChild.resourceId]
          : [];
    const checkIds = [itemResId, ...linkedCandidates];
    const used = usedSlotsForInterval(input.busyByRes, checkIds, nextStart, nextEnd);
    const primarySlot = findFirstFreeSlot(itemRow.quantity, used.get(itemResId) ?? new Set());
    if (primarySlot === null) input.onConflict(nextStart, nextEnd, checkIds);

    let linkedAction: PlannedBookingUpdate['linkedAction'] = { kind: 'none' };
    if (linkedIntent.mode === 'remove') {
      if (activeChild) linkedAction = { kind: 'cancel', childId: activeChild.id };
    } else if (linkedCandidates.length > 0) {
      const ordered =
        activeChild && linkedCandidates.includes(activeChild.resourceId)
          ? [
              activeChild.resourceId,
              ...linkedCandidates.filter((cid) => cid !== activeChild.resourceId),
            ]
          : linkedCandidates;
      let pickedId: string | null = null;
      let pickedSlot: number | null = null;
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
      if (!pickedId || pickedSlot === null) input.onConflict(nextStart, nextEnd, checkIds);
      linkedAction = activeChild
        ? { kind: 'update', childId: activeChild.id, resourceId: pickedId, slot: pickedSlot }
        : { kind: 'create', resourceId: pickedId, slot: pickedSlot };
    }

    // При смене ресурса, времени или добавлении/смене связанного ресурса пересчитываем согласование.
    const resChanged = itemResId !== item.resourceId;
    const linkedChanged =
      linkedAction.kind === 'create' ||
      (linkedAction.kind === 'update' && linkedAction.resourceId !== activeChild?.resourceId);
    const resultLinkedResId =
      linkedAction.kind === 'create' || linkedAction.kind === 'update'
        ? linkedAction.resourceId
        : null;
    const shouldRecalc =
      item.status === 'confirmed' && (resChanged || timeChanged || linkedChanged);
    const nextStatus: 'pending' | 'confirmed' = shouldRecalc
      ? resolveInitialBookingStatus({
          access: input.access,
          actor: input.actor,
          viewer: input.targetViewer,
          linkedViewer: linkedIntent.linkedViewer,
          typeRequiresApproval: targetType.requiresApproval,
          linkedRequiresApproval: Boolean(
            resultLinkedResId && linkedIntent.linkedType?.requiresApproval,
          ),
          primaryOwnerId: itemRow.owner_user_id,
          linkedOwnerId: resultLinkedResId
            ? (lockedMap.get(resultLinkedResId)?.owner_user_id ?? null)
            : null,
        })
      : (item.status as 'pending' | 'confirmed');

    recordBusySlot(input.busyByRes, itemResId, nextStart, nextEnd, primarySlot);
    if (linkedAction.kind === 'update' || linkedAction.kind === 'create') {
      recordBusySlot(
        input.busyByRes,
        linkedAction.resourceId,
        nextStart,
        nextEnd,
        linkedAction.slot,
      );
    }
    planned.push({
      item,
      activeChild,
      resourceId: itemResId,
      nextStart,
      nextEnd,
      primarySlot,
      nextStatus,
      resetDecision: shouldRecalc && nextStatus === 'pending',
      linkedAction,
    });
  }
  return planned;
}
