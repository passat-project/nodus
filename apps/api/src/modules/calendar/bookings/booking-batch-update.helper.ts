import { randomUUID } from 'node:crypto';
import type { CustomFieldValue, UpdateResourceBookingBody } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import type { PlannedBookingUpdate } from './resource-booking-update.helper.js';
import type { ResourceBookingsRepository } from './resource-bookings.repository.js';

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
}
