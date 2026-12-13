import {
  ErrorCode,
  type CustomFieldRef,
  type CustomFieldValue,
  type ResourceAccessActor,
  type ResourceBookingEventPayload,
  type ResourceTypeViewerAccess,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { CalendarAccessService } from '../calendar-access.service.js';
import { activeChildOf, type BookingWithRelations } from './booking-include.js';

/** Базовый outbox-payload для событий жизненного цикла бронирования (#470). */
function baseBookingPayload(
  fresh: BookingWithRelations,
  linkedResourceOwnerId: string | null,
): ResourceBookingEventPayload {
  return {
    bookingId: fresh.id,
    seriesId: fresh.seriesId,
    resourceId: fresh.resourceId,
    resourceName: fresh.resource.name,
    typeId: fresh.resource.typeId,
    holderUserId: fresh.holderUserId,
    createdById: fresh.createdById,
    resourceOwnerId: fresh.resource.ownerUserId,
    linkedResourceOwnerId,
    title: fresh.title,
    startsAt: fresh.startsAt.toISOString(),
    endsAt: fresh.endsAt ? fresh.endsAt.toISOString() : null,
    status: fresh.status as ResourceBookingEventPayload['status'],
    hideDetails: fresh.hideDetails,
  };
}

/** Outbox-payload для `resource.booking_status_changed` (согласование, отклонение, возврат). */
export function buildBookingStatusChangedPayload(
  fresh: BookingWithRelations,
  opts: {
    linkedResourceOwnerId: string | null;
    fromStatus: 'pending' | 'confirmed';
    toStatus: 'confirmed' | 'rejected' | 'returned';
    decidedById?: string;
    reason?: string | null;
    endsAtIso?: string;
  },
): ResourceBookingEventPayload {
  return {
    ...baseBookingPayload(fresh, opts.linkedResourceOwnerId),
    ...(opts.endsAtIso ? { endsAt: opts.endsAtIso } : {}),
    status: opts.toStatus,
    fromStatus: opts.fromStatus,
    toStatus: opts.toStatus,
    ...(opts.decidedById ? { decidedById: opts.decidedById } : {}),
    ...(opts.reason !== undefined ? { reason: opts.reason } : {}),
  };
}

/** Outbox-payload для `resource.booking_cancelled`. */
export function buildBookingCancelledPayload(
  fresh: BookingWithRelations,
  opts: {
    occurrencesCount: number;
    linkedResourceOwnerId: string | null;
    cancelledById: string;
    reason?: string | null;
  },
): ResourceBookingEventPayload {
  return {
    ...baseBookingPayload(fresh, opts.linkedResourceOwnerId),
    occurrencesCount: Math.max(1, opts.occurrencesCount),
    status: 'cancelled',
    cancelledById: opts.cancelledById,
    ...(opts.reason !== undefined ? { reason: opts.reason } : {}),
  };
}

/** Outbox-payload для `resource.booking_updated`. */
export function buildBookingUpdatedPayload(
  fresh: BookingWithRelations,
  occurrencesCount: number,
  opts?: { approvalRequested?: boolean; approvalManagerUserIds?: string[] },
): ResourceBookingEventPayload {
  return {
    ...baseBookingPayload(fresh, activeChildOf(fresh)?.resource.ownerUserId ?? null),
    occurrencesCount: Math.max(1, occurrencesCount),
    ...(opts?.approvalRequested ? { approvalRequested: true } : {}),
    ...(opts?.approvalManagerUserIds !== undefined
      ? { approvalManagerUserIds: opts.approvalManagerUserIds }
      : {}),
  };
}

/** Индексирует `customFieldRefs` по `ref.id` для выборки за O(число значений брони). */
export function indexRefsById(allRefs: readonly CustomFieldRef[]): Map<string, CustomFieldRef[]> {
  const map = new Map<string, CustomFieldRef[]>();
  for (const ref of allRefs) {
    const list = map.get(ref.id);
    if (list) list.push(ref);
    else map.set(ref.id, [ref]);
  }
  return map;
}

/** Выбирает из индекса только те `customFieldRefs`, чьи ID встречаются в значениях брони. */
export function pickRefsForValues(
  refsById: ReadonlyMap<string, readonly CustomFieldRef[]>,
  values: Readonly<Record<string, CustomFieldValue>>,
): CustomFieldRef[] {
  if (refsById.size === 0) return [];
  const seen = new Set<string>();
  const out: CustomFieldRef[] = [];
  const pushId = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    const matches = refsById.get(id);
    if (matches) out.push(...matches);
  };
  for (const val of Object.values(values)) {
    if (typeof val === 'string') pushId(val);
    else if (Array.isArray(val)) {
      for (const item of val) if (typeof item === 'string') pushId(item);
    }
  }
  return out;
}

/** Проверяет право `canManageBooking` (правка/отмена) на каждое затрагиваемое вхождение серии. */
export function assertCanManageTargets(
  targets: readonly BookingWithRelations[],
  actor: ResourceAccessActor,
  access: CalendarAccessService,
  errorMessage: string,
): void {
  for (const item of targets) {
    const itemViewer = access.viewerFor(item.resource.type.accessJson, actor);
    const allowed = access.canManageBooking({
      actor,
      viewer: itemViewer,
      holderUserId: item.holderUserId,
      createdById: item.createdById,
      resourceOwnerId: item.resource.ownerUserId,
    });
    if (!allowed) throw new DomainException(ErrorCode.FORBIDDEN, errorMessage);
  }
}

/** Вычисляет начальный статус (`pending`/`confirmed`) с учётом раздельных правил согласования типов. */
export function resolveInitialBookingStatus(input: {
  access: CalendarAccessService;
  actor: ResourceAccessActor;
  viewer: ResourceTypeViewerAccess;
  linkedViewer: ResourceTypeViewerAccess | null;
  typeRequiresApproval: boolean;
  linkedRequiresApproval: boolean;
  primaryOwnerId: string | null;
  linkedOwnerId: string | null;
}): 'pending' | 'confirmed' {
  const mainNeeds =
    input.typeRequiresApproval &&
    !input.access.canDecide({
      actor: input.actor,
      viewer: input.viewer,
      resourceOwnerId: input.primaryOwnerId,
      requiresApproval: true,
    });
  const linkedNeeds =
    input.linkedRequiresApproval &&
    input.linkedViewer !== null &&
    !input.access.canDecide({
      actor: input.actor,
      viewer: input.linkedViewer,
      resourceOwnerId: input.linkedOwnerId,
      requiresApproval: true,
    });
  return mainNeeds || linkedNeeds ? 'pending' : 'confirmed';
}

/** Собирает маскированную ссылку на родительскую бронь для дочерней брони (водителя). */
export function mapLinkedParentSummary(
  row: BookingWithRelations,
  actor: ResourceAccessActor,
  access: CalendarAccessService,
) {
  const parentRow = row.linkedParentBooking;
  if (!parentRow) return null;
  const parentViewer = access.viewerFor(parentRow.resource.type.accessJson, actor);
  // Отстранённый/отклонённый владелец дочернего ресурса не видит актуальный приватный заголовок родителя.
  const childRetainsAccess = row.status !== 'cancelled' && row.status !== 'rejected';
  const canSeeParent = access.canSeeDetails({
    actor,
    viewer: parentViewer,
    holderUserId: parentRow.holderUserId,
    createdById: parentRow.createdById,
    resourceOwnerId: parentRow.resource.ownerUserId,
    linkedResourceOwnerId: childRetainsAccess ? row.resource.ownerUserId : null,
  });
  const parentHidden = parentRow.hideDetails && !canSeeParent;
  return {
    id: parentRow.id,
    resourceId: parentRow.resourceId,
    resourceName: parentRow.resource.name,
    title: parentHidden ? null : parentRow.title,
    detailsHidden: parentHidden,
  };
}

/**
 * Вычисляет точный список активных получателей уведомления о согласовании по каждому
 * контуру с `requiresApproval`: активный `ownerUserId` этого контура, иначе менеджеры его типа.
 */
export async function resolvePendingApprovalManagers(input: {
  first: BookingWithRelations;
  type: { requiresApproval: boolean; accessJson: unknown };
  linkedType: { requiresApproval: boolean; accessJson: unknown } | null;
  access: CalendarAccessService;
  tx: TransactionClient;
}): Promise<string[] | undefined> {
  if (input.first.status !== 'pending') return undefined;
  const childOwnerId = activeChildOf(input.first)?.resource.ownerUserId ?? null;
  const ownerCandidates = [
    input.type.requiresApproval ? input.first.resource.ownerUserId : null,
    input.linkedType?.requiresApproval ? childOwnerId : null,
  ].filter((v): v is string => Boolean(v));
  const activeOwners = new Set(
    ownerCandidates.length > 0
      ? await input.access.filterActiveUserIds(ownerCandidates, input.tx)
      : [],
  );
  const recipients = new Set<string>();
  if (input.type.requiresApproval) {
    const mainOwner = input.first.resource.ownerUserId;
    if (mainOwner && activeOwners.has(mainOwner)) {
      recipients.add(mainOwner);
    } else {
      for (const id of await input.access.resolveApprovalManagerUserIds(
        input.type.accessJson,
        input.tx,
      )) {
        recipients.add(id);
      }
    }
  }
  if (input.linkedType?.requiresApproval) {
    if (childOwnerId && activeOwners.has(childOwnerId)) {
      recipients.add(childOwnerId);
    } else {
      for (const id of await input.access.resolveApprovalManagerUserIds(
        input.linkedType.accessJson,
        input.tx,
      )) {
        recipients.add(id);
      }
    }
  }
  return [...recipients];
}

/** Проверяет права актёра и допустимость режима создания брони (`POST /resources/bookings`). */
export function assertCreateBookingAccess(input: {
  userId: string;
  holderUserId: string;
  endsAt: string | null;
  needLinked: boolean;
  actor: ResourceAccessActor;
  viewer: ResourceTypeViewerAccess;
  linkedViewer: ResourceTypeViewerAccess | null;
  allowOpenEnded: boolean;
}): void {
  if (!input.viewer.canBook) {
    throw new DomainException(ErrorCode.FORBIDDEN, 'Нет прав на бронирование ресурсов этого типа');
  }
  if (input.needLinked && (!input.linkedViewer || !input.linkedViewer.canBook)) {
    throw new DomainException(
      ErrorCode.FORBIDDEN,
      'Нет прав на бронирование связанного типа ресурса',
    );
  }
  if (input.endsAt === null && !input.allowOpenEnded) {
    throw new DomainException(
      ErrorCode.RESOURCE_OPEN_ENDED_NOT_ALLOWED,
      'Бессрочная выдача запрещена для этого типа ресурса',
    );
  }
  if (
    input.holderUserId !== input.userId &&
    !input.viewer.canManageResources &&
    !input.actor.canManageAll
  ) {
    throw new DomainException(
      ErrorCode.FORBIDDEN,
      'Оформлять бронь на другого сотрудника могут только ответственные за ресурсы',
    );
  }
}
