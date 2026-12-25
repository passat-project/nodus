import { randomUUID } from 'node:crypto';
import {
  ErrorCode,
  type CustomFieldValue,
  type ResourceAccessActor,
  type ResourceTypeViewerAccess,
  type UpdateResourceBookingBody,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import type { CalendarAccessService } from '../calendar-access.service.js';
import type { LockedResourceRow } from '../resources/resources.repository.js';
import { resolveInitialBookingStatus } from './booking-events.helper.js';
import type { PlannedBookingUpdate, UpdateLinkedIntent } from './resource-booking-update.helper.js';
import type {
  BookingWithRelations,
  ResourceBookingsRepository,
} from './resource-bookings.repository.js';

/** Проверяет права на перенос связанной брони и пересчитывает статус согласования при `PATCH`. */
export function resolveUpdateStatusAndLinkedAccess(input: {
  item: BookingWithRelations;
  activeChild: PlannedBookingUpdate['activeChild'];
  itemRow: LockedResourceRow;
  resChanged: boolean;
  timeChanged: boolean;
  linkedAction: PlannedBookingUpdate['linkedAction'];
  linkedIntent: UpdateLinkedIntent;
  targetType: { requiresApproval: boolean };
  targetViewer: ResourceTypeViewerAccess;
  actor: ResourceAccessActor;
  access: CalendarAccessService;
  lockedMap: ReadonlyMap<string, LockedResourceRow>;
}): { nextStatus: 'pending' | 'confirmed'; resetDecision: boolean; notifyApproval: boolean } {
  const { item, activeChild, itemRow, resChanged, timeChanged, linkedAction, linkedIntent } = input;
  // В режиме `keep` берём фактический тип активной дочерней брони (на случай смены `linkedResourceTypeId`).
  const effectiveLinkedType =
    linkedIntent.mode === 'keep' && activeChild
      ? activeChild.resource.type
      : linkedIntent.linkedType;
  const effectiveLinkedViewer =
    linkedIntent.mode === 'keep' && activeChild
      ? input.access.viewerFor(activeChild.resource.type.accessJson, input.actor)
      : linkedIntent.linkedViewer;

  if (timeChanged && linkedAction.kind === 'update') {
    const linkedOwnerId = input.lockedMap.get(linkedAction.resourceId)?.owner_user_id ?? null;
    if (
      !effectiveLinkedViewer?.canBook &&
      !effectiveLinkedViewer?.canManageResources &&
      !input.actor.canManageAll &&
      linkedOwnerId !== input.actor.userId
    ) {
      throw new DomainException(
        ErrorCode.FORBIDDEN,
        'Нет прав на изменение времени связанного бронирования',
      );
    }
  }

  const linkedChanged =
    linkedAction.kind === 'create' ||
    linkedAction.kind === 'cancel' ||
    (linkedAction.kind === 'update' && linkedAction.resourceId !== activeChild?.resourceId);
  if (
    linkedChanged &&
    item.holderUserId !== input.actor.userId &&
    !input.targetViewer.canManageResources &&
    !input.actor.canManageAll
  ) {
    throw new DomainException(
      ErrorCode.FORBIDDEN,
      'Изменять связанный ресурс в чужом бронировании могут только ответственные за тип ресурса',
    );
  }
  const resultLinkedResId =
    linkedAction.kind === 'create' || linkedAction.kind === 'update'
      ? linkedAction.resourceId
      : null;
  const resultLinkedOwnerId = resultLinkedResId
    ? (input.lockedMap.get(resultLinkedResId)?.owner_user_id ?? null)
    : null;
  const shouldRecalc =
    (item.status === 'confirmed' || item.status === 'pending') &&
    (resChanged || timeChanged || linkedChanged);
  const nextStatus: 'pending' | 'confirmed' = shouldRecalc
    ? resolveInitialBookingStatus({
        access: input.access,
        actor: input.actor,
        viewer: input.targetViewer,
        linkedViewer: effectiveLinkedViewer,
        typeRequiresApproval: input.targetType.requiresApproval,
        linkedRequiresApproval: Boolean(resultLinkedResId && effectiveLinkedType?.requiresApproval),
        primaryOwnerId: itemRow.owner_user_id,
        linkedOwnerId: resultLinkedOwnerId,
      })
    : (item.status as 'pending' | 'confirmed');
  const resetDecision = shouldRecalc && item.status === 'confirmed' && nextStatus === 'pending';
  const prevLinkedOwnerId = activeChild?.resource.ownerUserId ?? null;
  const approverTargetChanged =
    (resChanged && itemRow.owner_user_id !== item.resource.ownerUserId) ||
    (linkedChanged &&
      Boolean(resultLinkedResId && effectiveLinkedType?.requiresApproval) &&
      (linkedAction.kind === 'create' || resultLinkedOwnerId !== prevLinkedOwnerId)) ||
    (linkedAction.kind === 'cancel' &&
      Boolean(activeChild?.resource.type.requiresApproval) &&
      input.targetType.requiresApproval);
  const notifyApproval = nextStatus === 'pending' && (resetDecision || approverTargetChanged);
  return { nextStatus, resetDecision, notifyApproval };
}

/** Элемент батчевого обновления бронирования ресурса через `jsonb_to_recordset`. */
export interface BatchBookingUpdateRow {
  id: string;
  resourceId: string;
  startsAt: Date;
  endsAt: Date | null;
  slotIndex: number;
  status: string;
  decidedById: string | null;
  decidedAt: Date | null;
  decisionReason: string | null;
  title: string;
  comment: string | null;
  hideDetails: boolean;
  /** Если `undefined`, колонка `custom_fields` в БД сохраняет прежнее значение. */
  customFields?: Record<string, CustomFieldValue>;
}

/**
 * Выполняет батчевое обновление набора бронирований одним параметризованным SQL-запросом
 * `UPDATE ... FROM jsonb_to_recordset($1::jsonb)`, устраняя N+1 внутри `FOR UPDATE`-транзакции.
 */
export async function executeBatchBookingUpdate(
  rows: readonly BatchBookingUpdateRow[],
  tx: TransactionClient,
): Promise<void> {
  if (rows.length === 0) return;
  const payload = JSON.stringify(
    rows.map((r) => ({
      id: r.id,
      resource_id: r.resourceId,
      starts_at: r.startsAt.toISOString(),
      ends_at: r.endsAt ? r.endsAt.toISOString() : null,
      slot_index: r.slotIndex,
      status: r.status,
      decided_by_id: r.decidedById,
      decided_at: r.decidedAt ? r.decidedAt.toISOString() : null,
      decision_reason: r.decisionReason,
      title: r.title,
      comment: r.comment,
      hide_details: r.hideDetails,
      custom_fields: r.customFields ?? null,
    })),
  );
  await tx.$executeRaw`
    UPDATE "resource_bookings" AS rb
       SET "resource_id" = v.resource_id,
           "starts_at" = v.starts_at,
           "ends_at" = v.ends_at,
           "slot_index" = v.slot_index,
           "status" = v.status,
           "decided_by_id" = v.decided_by_id,
           "decided_at" = v.decided_at,
           "decision_reason" = v.decision_reason,
           "title" = v.title,
           "comment" = v.comment,
           "hide_details" = v.hide_details,
           "custom_fields" = COALESCE(v.custom_fields, rb."custom_fields"),
           "updated_at" = NOW()
      FROM jsonb_to_recordset(${payload}::jsonb) AS v(
        id uuid,
        resource_id uuid,
        starts_at timestamptz,
        ends_at timestamptz,
        slot_index smallint,
        status text,
        decided_by_id uuid,
        decided_at timestamptz,
        decision_reason text,
        title text,
        comment text,
        hide_details boolean,
        custom_fields jsonb
      )
     WHERE rb."id" = v.id
  `;
}

/** Применяет запланированные правки батчами (без N+1 SQL внутри `FOR UPDATE`-транзакции). */
export async function applyPlannedUpdates(input: {
  bookingsRepo: ResourceBookingsRepository;
  tx: TransactionClient;
  planned: readonly PlannedBookingUpdate[];
  body: UpdateResourceBookingBody;
  preparedCf: Record<string, CustomFieldValue> | undefined;
}): Promise<void> {
  const { bookingsRepo, tx, planned, body, preparedCf } = input;
  const cancelChildIds: string[] = [];
  const mutableIds: string[] = [];
  for (const p of planned) {
    mutableIds.push(p.item.id);
    if (p.linkedAction.kind === 'cancel') cancelChildIds.push(p.linkedAction.childId);
    else if (p.linkedAction.kind === 'update') mutableIds.push(p.linkedAction.childId);
  }
  if (cancelChildIds.length > 0) await bookingsRepo.cancelManyByIds(cancelChildIds, tx);
  if (planned.length > 1) await bookingsRepo.shiftSlotsTemporarily(mutableIds, tx);

  const parentRows: BatchBookingUpdateRow[] = [];
  const childRows: BatchBookingUpdateRow[] = [];
  const newChildren: Prisma.ResourceBookingCreateManyInput[] = [];
  for (const p of planned) {
    const nextTitle = body.title !== undefined ? body.title.trim() : p.item.title;
    const nextComment = body.comment !== undefined ? body.comment : p.item.comment;
    const nextHide = body.hideDetails !== undefined ? body.hideDetails : p.item.hideDetails;
    const decidedById = p.resetDecision ? null : p.item.decidedById;
    const decidedAt = p.resetDecision ? null : p.item.decidedAt;
    const decisionReason = p.resetDecision ? null : p.item.decisionReason;

    parentRows.push({
      id: p.item.id,
      resourceId: p.resourceId,
      startsAt: p.nextStart,
      endsAt: p.nextEnd,
      slotIndex: p.primarySlot,
      status: p.nextStatus,
      decidedById,
      decidedAt,
      decisionReason,
      title: nextTitle,
      comment: nextComment,
      hideDetails: nextHide,
      ...(preparedCf !== undefined ? { customFields: preparedCf } : {}),
    });
    if (p.linkedAction.kind === 'update') {
      childRows.push({
        id: p.linkedAction.childId,
        resourceId: p.linkedAction.resourceId,
        startsAt: p.nextStart,
        endsAt: p.nextEnd,
        slotIndex: p.linkedAction.slot,
        status: p.nextStatus,
        decidedById,
        decidedAt,
        decisionReason,
        title: nextTitle,
        comment: nextComment,
        hideDetails: nextHide,
      });
    } else if (p.linkedAction.kind === 'create') {
      newChildren.push({
        id: randomUUID(),
        resourceId: p.linkedAction.resourceId,
        seriesId: p.item.seriesId,
        linkedParentBookingId: p.item.id,
        holderUserId: p.item.holderUserId,
        createdById: p.item.createdById,
        title: nextTitle,
        comment: nextComment,
        startsAt: p.nextStart,
        endsAt: p.nextEnd,
        slotIndex: p.linkedAction.slot,
        status: p.nextStatus,
        hideDetails: nextHide,
        customFields: {},
      });
    }
  }
  await bookingsRepo.batchUpdateBookings(parentRows, tx);
  if (childRows.length > 0) await bookingsRepo.batchUpdateBookings(childRows, tx);
  if (newChildren.length > 0) await bookingsRepo.createManyBookings(newChildren, tx);
  // Исторические/отменённые дочерние копии скрываем монотонно (только при включении hideDetails: true).
  if (body.hideDetails === true && typeof bookingsRepo.syncChildrenHideDetails === 'function') {
    await bookingsRepo.syncChildrenHideDetails(
      planned.map((p) => p.item.id),
      true,
      tx,
    );
  }
}
