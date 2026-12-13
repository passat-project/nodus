import { Inject, Injectable, forwardRef } from '@nestjs/common';
import {
  recurrenceRuleSchema,
  type AuthUser,
  type CustomFieldRef,
  type CustomFieldValue,
  type ResourceAccessActor,
  type ResourceBooking,
  type ResourceBookingConflict,
  type ResourceBookingSuggestedSlot,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import { CalendarAccessService } from '../calendar-access.service.js';
import { ResourcesRepository } from '../resources/resources.repository.js';
import { computeSuggestedSlots } from './booking-conflict.helpers.js';
import {
  ResourceBookingsRepository,
  type BookingWithRelations,
} from './resource-bookings.repository.js';

/**
 * Презентер бронирований ресурсов (#470):
 * - батчевая гидратация `UserRef` и `customFieldRefs` без N+1;
 * - строгая маскировка `hideDetails` для посторонних (включая `409 conflicts` и `linkedParentBooking`);
 * - вычисление матрицы действий `permissions` (`canEdit`, `canCancel`, `canDecide`, `canReturn`).
 */
@Injectable()
export class BookingPresenterService {
  constructor(
    private readonly access: CalendarAccessService,
    private readonly bookingsRepo: ResourceBookingsRepository,
    private readonly resourcesRepo: ResourcesRepository,
    @Inject(USER_PROFILE_READER) private readonly users: UserProfileReader,
    @Inject(forwardRef(() => CUSTOM_FIELD_REGISTRY))
    private readonly cfRegistry: CustomFieldRegistry,
  ) {}

  /** Преобразует список записей Prisma в контрактные DTO с учётом прав зрителя. */
  async presentMany(
    rows: readonly BookingWithRelations[],
    user: AuthUser,
    actor?: ResourceAccessActor,
    tx?: TransactionClient,
  ): Promise<ResourceBooking[]> {
    if (rows.length === 0) return [];
    const resolvedActor = actor ?? (await this.access.resolveActor(user, tx));
    const holderIds = [...new Set(rows.map((r) => r.holderUserId))];
    const userRefs = await this.users.findRefs(holderIds, tx);
    const userMap = new Map(userRefs.map((u) => [u.id, u]));

    const visibleCfValues: Record<string, CustomFieldValue>[] = [];
    const rowVisibility = rows.map((row) => {
      const viewer = this.access.viewerFor(row.resource.type.accessJson, resolvedActor);
      const child = row.linkedChildBookings[0] ?? null;
      const canSee = this.access.canSeeDetails({
        actor: resolvedActor,
        viewer,
        holderUserId: row.holderUserId,
        createdById: row.createdById,
        resourceOwnerId: row.resource.ownerUserId,
        linkedResourceOwnerId: child?.resource.ownerUserId ?? null,
      });
      const detailsHidden = row.hideDetails && !canSee;
      const rawCf = (row.customFields ?? {}) as Record<string, CustomFieldValue>;
      if (!detailsHidden && Object.keys(rawCf).length > 0) {
        visibleCfValues.push(rawCf);
      }
      return { viewer, child, canSee, detailsHidden, rawCf };
    });

    const allRefs: CustomFieldRef[] =
      visibleCfValues.length > 0 ? await this.cfRegistry.refsMany(visibleCfValues, user, tx) : [];
    const nowMs = Date.now();

    return rows.map((row, index) => {
      const { viewer, child, canSee, detailsHidden, rawCf } = rowVisibility[index]!;
      const isChild = row.linkedParentBookingId !== null;
      const isActive = row.status === 'pending' || row.status === 'confirmed';
      const started = row.startsAt.getTime() <= nowMs;
      const canDecide =
        !isChild &&
        row.status === 'pending' &&
        this.access.canDecide({
          actor: resolvedActor,
          viewer,
          resourceOwnerId: row.resource.ownerUserId,
          linkedResourceOwnerId: child?.resource.ownerUserId ?? null,
        });

      const parentRow = row.linkedParentBooking;
      let linkedParentBooking: ResourceBooking['linkedParentBooking'] = null;
      if (parentRow) {
        const parentViewer = this.access.viewerFor(
          parentRow.resource.type.accessJson,
          resolvedActor,
        );
        const canSeeParent = this.access.canSeeDetails({
          actor: resolvedActor,
          viewer: parentViewer,
          holderUserId: parentRow.holderUserId,
          createdById: parentRow.createdById,
          resourceOwnerId: parentRow.resource.ownerUserId,
          linkedResourceOwnerId: row.resource.ownerUserId,
        });
        const parentHidden = parentRow.hideDetails && !canSeeParent;
        linkedParentBooking = {
          id: parentRow.id,
          resourceId: parentRow.resourceId,
          resourceName: parentRow.resource.name,
          title: parentHidden ? null : parentRow.title,
          detailsHidden: parentHidden,
        };
      }

      const parsedRecurrence = row.series?.recurrenceJson
        ? recurrenceRuleSchema.safeParse(row.series.recurrenceJson)
        : null;
      const holder = userMap.get(row.holderUserId) ?? {
        id: row.holderUserId,
        displayName: 'Сотрудник',
        avatarUrl: null,
      };

      // Отдаём только те customFieldRefs, чьи значения реально относятся к этой видимой брони.
      const rowRefs = detailsHidden ? [] : filterRefsForValues(allRefs, rawCf);

      return {
        id: row.id,
        resourceId: row.resourceId,
        resourceName: row.resource.name,
        resourceTypeId: row.resource.typeId,
        resourceColor: row.resource.color ?? row.resource.type.color,
        seriesId: row.seriesId,
        eventId: row.eventId,
        linkedParentBookingId: row.linkedParentBookingId,
        linkedChildBooking: child
          ? {
              id: child.id,
              resourceId: child.resourceId,
              resourceName: child.resource.name,
              ownerUserId: child.resource.ownerUserId,
              status: child.status as ResourceBooking['status'],
            }
          : null,
        linkedParentBooking,
        holderUserId: row.holderUserId,
        holder,
        createdById: row.createdById,
        title: detailsHidden ? null : row.title,
        comment: detailsHidden ? null : row.comment,
        startsAt: row.startsAt.toISOString(),
        endsAt: row.endsAt ? row.endsAt.toISOString() : null,
        slotIndex: row.slotIndex,
        status: row.status as ResourceBooking['status'],
        hideDetails: row.hideDetails,
        detailsHidden,
        customFields: detailsHidden ? {} : rawCf,
        customFieldRefs: rowRefs,
        decidedById: row.decidedById,
        decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
        decisionReason: row.decisionReason,
        returnedAt: row.returnedAt ? row.returnedAt.toISOString() : null,
        returnedById: row.returnedById,
        recurrence: parsedRecurrence?.success ? parsedRecurrence.data : null,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
        permissions: {
          canEdit: !isChild && isActive && canSee,
          canCancel: !isChild && isActive && canSee,
          canDecide,
          canReturn: !isChild && row.status === 'confirmed' && started && canSee,
        },
      };
    });
  }

  /** Преобразует одну бронь в DTO. */
  async presentOne(
    row: BookingWithRelations,
    user: AuthUser,
    actor?: ResourceAccessActor,
    tx?: TransactionClient,
  ): Promise<ResourceBooking> {
    const list = await this.presentMany([row], user, actor, tx);
    return list[0]!;
  }

  /**
   * Собирает маскированный список `conflicts` и альтернативные `suggestedSlots`
   * (вызывается ВНЕ откатившейся транзакции при конфликте или из `POST /availability`).
   */
  async buildConflictReport(input: {
    candidateResourceIds: readonly string[];
    linkedCandidateIds?: readonly string[];
    startsAt: Date;
    endsAt: Date | null;
    excludeBookingIds?: readonly string[];
    actor: ResourceAccessActor;
  }): Promise<{
    conflicts: ResourceBookingConflict[];
    suggestedSlots: ResourceBookingSuggestedSlot[];
  }> {
    const allIds = [
      ...new Set([...input.candidateResourceIds, ...(input.linkedCandidateIds ?? [])]),
    ];
    const overlapping = await this.bookingsRepo.findOverlappingActive({
      resourceIds: allIds,
      startsAt: input.startsAt,
      endsAt: input.endsAt,
      excludeBookingIds: input.excludeBookingIds,
    });
    const holderIds = [...new Set(overlapping.map((b) => b.holderUserId))];
    const holderRefs = holderIds.length > 0 ? await this.users.findRefs(holderIds) : [];
    const holderMap = new Map(holderRefs.map((u) => [u.id, u.displayName]));

    const conflicts: ResourceBookingConflict[] = overlapping.map((item) => {
      const viewer = this.access.viewerFor(item.resource.type.accessJson, input.actor);
      const canSee = this.access.canSeeDetails({
        actor: input.actor,
        viewer,
        holderUserId: item.holderUserId,
        createdById: item.createdById,
        resourceOwnerId: item.resource.ownerUserId,
      });
      const detailsHidden = item.hideDetails && !canSee;
      return {
        bookingId: item.id,
        resourceId: item.resourceId,
        resourceName: item.resource.name,
        startsAt: item.startsAt.toISOString(),
        endsAt: item.endsAt ? item.endsAt.toISOString() : null,
        status: item.status as ResourceBookingConflict['status'],
        holderName: holderMap.get(item.holderUserId) ?? null,
        title: detailsHidden ? null : item.title,
        detailsHidden,
      };
    });

    if (!input.endsAt || input.candidateResourceIds.length === 0) {
      return { conflicts, suggestedSlots: [] };
    }
    const rangeEnd = new Date(input.startsAt.getTime() + 4 * 86_400_000);
    const [resources, busyRows] = await Promise.all([
      this.resourcesRepo.findAll({ ids: allIds }),
      this.bookingsRepo.findBusyInRange(
        allIds,
        new Date(input.startsAt.getTime() - 86_400_000),
        rangeEnd,
        input.excludeBookingIds?.[0],
      ),
    ]);
    const busyByRes = new Map<
      string,
      Array<{ startsAt: Date; endsAt: Date | null; slotIndex: number }>
    >();
    for (const b of busyRows) {
      const arr = busyByRes.get(b.resourceId) ?? [];
      arr.push(b);
      busyByRes.set(b.resourceId, arr);
    }
    const resMap = new Map(resources.map((r) => [r.id, r]));
    const candidates = input.candidateResourceIds
      .map((id) => resMap.get(id))
      .filter((r): r is NonNullable<typeof r> => Boolean(r && r.status === 'available'))
      .map((r) => ({
        id: r.id,
        name: r.name,
        quantity: r.quantity,
        busy: busyByRes.get(r.id) ?? [],
      }));
    const linkedCandidates = (input.linkedCandidateIds ?? [])
      .map((id) => resMap.get(id))
      .filter((r): r is NonNullable<typeof r> => Boolean(r && r.status === 'available'))
      .map((r) => ({ id: r.id, quantity: r.quantity, busy: busyByRes.get(r.id) ?? [] }));

    const suggestedSlots = computeSuggestedSlots({
      startsAt: input.startsAt,
      endsAt: input.endsAt,
      candidates,
      linkedCandidates: linkedCandidates.length > 0 ? linkedCandidates : undefined,
    });
    return { conflicts, suggestedSlots };
  }
}

/** Оставляет только те `customFieldRefs`, чьи ID реально встречаются в значениях данной брони. */
function filterRefsForValues(
  allRefs: readonly CustomFieldRef[],
  values: Readonly<Record<string, CustomFieldValue>>,
): CustomFieldRef[] {
  if (allRefs.length === 0) return [];
  const referencedIds = new Set<string>();
  for (const val of Object.values(values)) {
    if (typeof val === 'string') referencedIds.add(val);
    else if (Array.isArray(val)) {
      for (const item of val) if (typeof item === 'string') referencedIds.add(item);
    }
  }
  if (referencedIds.size === 0) return [];
  return allRefs.filter((ref) => referencedIds.has(ref.id));
}
