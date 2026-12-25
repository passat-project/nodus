import { Injectable } from '@nestjs/common';
import {
  ErrorCode,
  type AuthUser,
  type ResourceAvailabilityBody,
  type ResourceAvailabilityResponse,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { CalendarAccessService } from '../calendar-access.service.js';
import { serializationRetryError } from '../meetings/meetings-write.helpers.js';
import { ResourceTypesRepository } from '../resource-types/resource-types.repository.js';
import { ResourcesRepository } from '../resources/resources.repository.js';
import { findFirstFreeSlot } from './booking-conflict.helpers.js';
import { BookingPresenterService } from './booking-presenter.service.js';
import { ResourceBookingsRepository } from './resource-bookings.repository.js';

/**
 * Сервис подбора кандидатов и живой проверки доступности ресурсов (`POST /resources/availability`, #470).
 * Используется и для предварительной проверки в форме бронирования, и внутри `ResourceBookingsService.create`.
 */
@Injectable()
export class BookingAvailabilityService {
  constructor(
    private readonly bookingsRepo: ResourceBookingsRepository,
    private readonly resourcesRepo: ResourcesRepository,
    private readonly typesRepo: ResourceTypesRepository,
    private readonly access: CalendarAccessService,
    private readonly presenter: BookingPresenterService,
  ) {}

  /** Подбирает списки кандидатов основного и связанного ресурса, проверяя тип и статусы. */
  async resolveCandidates(
    selection: ResourceAvailabilityBody['selection'],
    withLinked: boolean,
    linkedResourceId: string | null | undefined,
    tx?: TransactionClient,
    opts?: { lockTypesForShare?: boolean },
  ) {
    let typeId: string;
    let primaryIds: string[];

    if (selection.mode === 'resource') {
      const res = await this.resourcesRepo.findById(selection.resourceId, tx);
      if (!res) throw new DomainException(ErrorCode.NOT_FOUND, 'Ресурс не найден');
      if (res.status !== 'available') {
        throw new DomainException(ErrorCode.RESOURCE_UNAVAILABLE, 'Ресурс временно недоступен');
      }
      typeId = res.typeId;
      primaryIds = [res.id];
    } else {
      typeId = selection.typeId;
      const list = await this.resourcesRepo.findAll({ typeId, status: 'available' }, tx);
      primaryIds = list.map((r) => r.id);
    }

    let lockedTypeSet: Set<string> | null = null;
    if (opts?.lockTypesForShare && tx && typeof this.typesRepo.lockByIdsForShare === 'function') {
      const preType = await this.typesRepo.findById(typeId, tx);
      const lockTypeIds = [
        typeId,
        ...(withLinked && preType?.linkedResourceTypeId ? [preType.linkedResourceTypeId] : []),
      ];
      await this.typesRepo.lockByIdsForShare(lockTypeIds, tx);
      lockedTypeSet = new Set(lockTypeIds);
    }

    const type = await this.typesRepo.findById(typeId, tx);
    if (!type || type.archivedAt !== null) {
      throw new DomainException(ErrorCode.NOT_FOUND, 'Тип ресурса не найден');
    }
    if (
      lockedTypeSet &&
      withLinked &&
      type.linkedResourceTypeId &&
      !lockedTypeSet.has(type.linkedResourceTypeId)
    ) {
      throw serializationRetryError();
    }

    let linkedType = null;
    let linkedIds: string[] = [];
    if (type.linkedResourceTypeId && !type.linkedResourceOptional && !withLinked) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Для этого типа ресурса обязателен связанный ресурс',
      );
    }
    if (withLinked && type.linkedResourceTypeId) {
      linkedType = await this.typesRepo.findById(type.linkedResourceTypeId, tx);
      if (!linkedType || linkedType.archivedAt !== null) {
        throw new DomainException(
          ErrorCode.RESOURCE_UNAVAILABLE,
          'Связанный тип ресурса не найден или находится в архиве',
        );
      }
      if (linkedResourceId) {
        const lRes = await this.resourcesRepo.findById(linkedResourceId, tx);
        if (!lRes || lRes.typeId !== type.linkedResourceTypeId) {
          throw new DomainException(
            ErrorCode.VALIDATION_FAILED,
            'Связанный ресурс не относится к связанному типу',
          );
        }
        if (lRes.status !== 'available') {
          throw new DomainException(ErrorCode.RESOURCE_UNAVAILABLE, 'Связанный ресурс недоступен');
        }
        linkedIds = [lRes.id];
      } else {
        const lList = await this.resourcesRepo.findAll(
          { typeId: type.linkedResourceTypeId, status: 'available' },
          tx,
        );
        linkedIds = lList.map((r) => r.id);
      }
    }
    return { type, linkedType, primaryIds, linkedIds };
  }

  /** Живая проверка доступности ресурса и связанного ресурса (`POST /resources/availability`). */
  async check(
    user: AuthUser,
    body: ResourceAvailabilityBody,
  ): Promise<ResourceAvailabilityResponse> {
    const startsAt = new Date(body.startsAt);
    const endsAt = body.endsAt ? new Date(body.endsAt) : null;
    if (endsAt && endsAt <= startsAt) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Окончание должно быть позже начала');
    }
    const actor = await this.access.resolveActor(user);
    const { type, primaryIds, linkedIds } = await this.resolveCandidates(
      body.selection,
      Boolean(body.withLinked),
      body.linkedResourceId,
    );
    const needLinked = Boolean(body.withLinked && type.linkedResourceTypeId);
    const allIds = [...new Set([...primaryIds, ...linkedIds])];
    // При редактировании парной брони исключаем и родительскую, и её активную дочернюю бронь (#470).
    let excludeIds: string[] | undefined;
    if (body.excludeBookingId) {
      const childIds = await this.bookingsRepo.findActiveChildIds([body.excludeBookingId]);
      excludeIds = [body.excludeBookingId, ...childIds];
    }
    const [resources, overlapping] = await Promise.all([
      this.resourcesRepo.findAll({ ids: allIds }),
      this.bookingsRepo.findOverlappingActive({
        resourceIds: allIds,
        startsAt,
        endsAt,
        excludeBookingIds: excludeIds,
      }),
    ]);
    const resMap = new Map(resources.map((r) => [r.id, r]));
    const usedByRes = new Map<string, Set<number>>();
    for (const b of overlapping) {
      const s = usedByRes.get(b.resourceId) ?? new Set<number>();
      s.add(b.slotIndex);
      usedByRes.set(b.resourceId, s);
    }

    const freePrimary = primaryIds.find((id) => {
      const r = resMap.get(id);
      return (
        r &&
        r.status === 'available' &&
        findFirstFreeSlot(r.quantity, usedByRes.get(id) ?? new Set()) !== null
      );
    });
    const freeLinked = needLinked
      ? linkedIds.find((id) => {
          const r = resMap.get(id);
          return (
            r &&
            r.status === 'available' &&
            findFirstFreeSlot(r.quantity, usedByRes.get(id) ?? new Set()) !== null
          );
        })
      : null;

    if (freePrimary && (!needLinked || freeLinked)) {
      return {
        available: true,
        selectedResourceId: freePrimary,
        selectedLinkedResourceId: freeLinked ?? null,
        conflicts: [],
        suggestedSlots: [],
      };
    }

    const report = await this.presenter.buildConflictReport({
      candidateResourceIds: primaryIds,
      linkedCandidateIds: needLinked ? linkedIds : [],
      startsAt,
      endsAt,
      excludeBookingIds: excludeIds,
      actor,
    });
    return {
      available: false,
      selectedResourceId: null,
      selectedLinkedResourceId: null,
      conflicts: report.conflicts,
      suggestedSlots: report.suggestedSlots,
    };
  }
}
