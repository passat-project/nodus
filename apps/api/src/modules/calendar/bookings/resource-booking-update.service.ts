import { Inject, Injectable, forwardRef } from '@nestjs/common';
import {
  ErrorCode,
  RESOURCE_EVENTS,
  type AuthUser,
  type CustomFieldValue,
  type ResourceBooking,
  type UpdateResourceBookingBody,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import { CalendarAccessService, parseResourceTypeForm } from '../calendar-access.service.js';
import { ResourcesRepository } from '../resources/resources.repository.js';
import {
  assertRequiredFormSlots,
  bookingConflictException,
  findFirstFreeSlot,
  isExclusionViolation,
} from './booking-conflict.helpers.js';
import { BookingPresenterService } from './booking-presenter.service.js';
import { ResourceBookingsRepository } from './resource-bookings.repository.js';

/** Внутренний сигнал конфликта при редактировании брони (для расчёта `conflicts` вне tx). */
class UpdateConflictSignal extends Error {
  constructor(
    public readonly startsAt: Date,
    public readonly endsAt: Date | null,
    public readonly resourceIds: string[],
    public readonly excludeIds: string[],
  ) {
    super('update_conflict');
  }
}

/**
 * Сервис редактирования бронирований и серий (`PATCH /resources/bookings/:id`, #470, Р3/Р4).
 * Поддерживает `scope: 'this' | 'following' | 'all'`, синхронное зеркалирование на дочернюю
 * бронь связанного ресурса (водителя) и перехват `23P01` с маскировкой конфликтов.
 */
@Injectable()
export class ResourceBookingUpdateService {
  constructor(
    private readonly bookingsRepo: ResourceBookingsRepository,
    private readonly resourcesRepo: ResourcesRepository,
    private readonly access: CalendarAccessService,
    private readonly presenter: BookingPresenterService,
    private readonly txRunner: TransactionRunner,
    private readonly events: EventBus,
    @Inject(forwardRef(() => CUSTOM_FIELD_REGISTRY))
    private readonly cfRegistry: CustomFieldRegistry,
  ) {}

  /** Редактирует одиночное бронирование или будущие/активные вхождения серии. */
  async update(
    user: AuthUser,
    id: string,
    body: UpdateResourceBookingBody,
  ): Promise<ResourceBooking> {
    const actor = await this.access.resolveActor(user);
    const scope = body.scope ?? 'this';
    const conflictRef: {
      current: {
        startsAt: Date;
        endsAt: Date | null;
        resourceIds: string[];
        excludeIds: string[];
      } | null;
    } = { current: null };

    try {
      const updated = await this.txRunner.runRetryable(async (tx) => {
        const current = await this.bookingsRepo.findById(id, tx);
        if (!current) throw new DomainException(ErrorCode.NOT_FOUND, 'Бронирование не найдено');
        if (current.linkedParentBookingId !== null) {
          throw new DomainException(
            ErrorCode.RESOURCE_LINKED_BOOKING_MANAGED_BY_PARENT,
            'Связанная бронь управляется через родительское бронирование',
          );
        }
        if (current.status !== 'pending' && current.status !== 'confirmed') {
          throw new DomainException(
            ErrorCode.RESOURCE_BOOKING_INVALID_STATE,
            'Нельзя редактировать завершённое или отменённое бронирование',
          );
        }

        const viewer = this.access.viewerFor(current.resource.type.accessJson, actor);
        const child = current.linkedChildBookings[0] ?? null;
        const canEdit = this.access.canSeeDetails({
          actor,
          viewer,
          holderUserId: current.holderUserId,
          createdById: current.createdById,
          resourceOwnerId: current.resource.ownerUserId,
          linkedResourceOwnerId: child?.resource.ownerUserId ?? null,
        });
        if (!canEdit) throw new DomainException(ErrorCode.FORBIDDEN, 'Нет прав на правку брони');

        const targets =
          scope !== 'this' && current.seriesId
            ? await this.bookingsRepo.findSeriesTargets(
                current.seriesId,
                scope === 'following' ? current.startsAt : null,
                new Date(),
                tx,
              )
            : [current];

        const targetResId = body.resourceId ?? current.resourceId;
        const targetRes = await this.resourcesRepo.findById(targetResId, tx);
        if (!targetRes) throw new DomainException(ErrorCode.NOT_FOUND, 'Ресурс не найден');
        if (targetRes.status !== 'available') {
          throw new DomainException(ErrorCode.RESOURCE_UNAVAILABLE, 'Ресурс временно недоступен');
        }
        const targetType = await tx.resourceType.findUnique({ where: { id: targetRes.typeId } });
        if (!targetType) throw new DomainException(ErrorCode.NOT_FOUND, 'Тип ресурса не найден');
        if (body.endsAt === null && !targetType.allowOpenEnded) {
          throw new DomainException(
            ErrorCode.RESOURCE_OPEN_ENDED_NOT_ALLOWED,
            'Бессрочная выдача запрещена для этого типа ресурса',
          );
        }

        const lockIds = new Set<string>([targetResId]);
        for (const item of targets) {
          lockIds.add(item.resourceId);
          const itemChild = item.linkedChildBookings[0];
          if (itemChild) lockIds.add(itemChild.resourceId);
        }
        const lockedRows = await this.resourcesRepo.lockByIdsForUpdate([...lockIds], tx);
        const lockedMap = new Map(lockedRows.map((r) => [r.id, r]));

        const startDeltaMs =
          body.startsAt !== undefined ? Date.parse(body.startsAt) - current.startsAt.getTime() : 0;
        const newDurationMs =
          body.startsAt !== undefined && body.endsAt !== undefined && body.endsAt !== null
            ? Date.parse(body.endsAt) - Date.parse(body.startsAt)
            : body.endsAt !== undefined && body.endsAt !== null
              ? Date.parse(body.endsAt) - current.startsAt.getTime()
              : null;

        let preparedCf: Record<string, CustomFieldValue> | undefined;
        if (body.customFields !== undefined) {
          const { next } = await this.cfRegistry.prepareUpdate(
            {
              target: { kind: 'resource_type', id: targetRes.typeId },
              current: (current.customFields ?? {}) as Record<string, CustomFieldValue>,
              patch: body.customFields,
              actor: user,
            },
            tx,
          );
          assertRequiredFormSlots(parseResourceTypeForm(targetType.formJson), next);
          preparedCf = next;
        }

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

          if (nextEnd !== null && nextEnd <= nextStart) {
            throw new DomainException(
              ErrorCode.VALIDATION_FAILED,
              'Окончание должно быть позже начала',
            );
          }

          const itemChild = item.linkedChildBookings[0] ?? null;
          const excludeIds = itemChild ? [item.id, itemChild.id] : [item.id];
          const checkResourceIds = itemChild ? [targetResId, itemChild.resourceId] : [targetResId];
          conflictRef.current = {
            startsAt: nextStart,
            endsAt: nextEnd,
            resourceIds: checkResourceIds,
            excludeIds,
          };

          const overlapping = await this.bookingsRepo.findOverlappingActive(
            {
              resourceIds: checkResourceIds,
              startsAt: nextStart,
              endsAt: nextEnd,
              excludeBookingIds: excludeIds,
            },
            tx,
          );
          const usedPrimary = new Set(
            overlapping.filter((o) => o.resourceId === targetResId).map((o) => o.slotIndex),
          );
          const primarySlot = findFirstFreeSlot(lockedMap.get(targetResId)!.quantity, usedPrimary);
          if (primarySlot === null) {
            throw new UpdateConflictSignal(nextStart, nextEnd, checkResourceIds, excludeIds);
          }

          let childSlot: number | null = null;
          if (itemChild) {
            const usedChild = new Set(
              overlapping
                .filter((o) => o.resourceId === itemChild.resourceId)
                .map((o) => o.slotIndex),
            );
            childSlot = findFirstFreeSlot(lockedMap.get(itemChild.resourceId)!.quantity, usedChild);
            if (childSlot === null) {
              throw new UpdateConflictSignal(nextStart, nextEnd, checkResourceIds, excludeIds);
            }
          }

          await this.bookingsRepo.updateBooking(
            item.id,
            {
              resourceId: targetResId,
              startsAt: nextStart,
              endsAt: nextEnd,
              slotIndex: primarySlot,
              ...(body.title !== undefined ? { title: body.title.trim() } : {}),
              ...(body.comment !== undefined ? { comment: body.comment } : {}),
              ...(body.hideDetails !== undefined ? { hideDetails: body.hideDetails } : {}),
              ...(preparedCf !== undefined
                ? { customFields: preparedCf as unknown as Prisma.InputJsonValue }
                : {}),
            },
            tx,
          );

          if (itemChild && childSlot !== null) {
            await this.bookingsRepo.updateBooking(
              itemChild.id,
              {
                startsAt: nextStart,
                endsAt: nextEnd,
                slotIndex: childSlot,
                ...(body.title !== undefined ? { title: body.title.trim() } : {}),
                ...(body.comment !== undefined ? { comment: body.comment } : {}),
                ...(body.hideDetails !== undefined ? { hideDetails: body.hideDetails } : {}),
              },
              tx,
            );
          }
        }

        const fresh = (await this.bookingsRepo.findById(current.id, tx))!;
        await this.events.emit(
          tx,
          RESOURCE_EVENTS.BOOKING_UPDATED,
          {
            bookingId: fresh.id,
            seriesId: fresh.seriesId,
            occurrencesCount: targets.length,
            resourceId: fresh.resourceId,
            resourceName: fresh.resource.name,
            typeId: fresh.resource.typeId,
            holderUserId: fresh.holderUserId,
            createdById: fresh.createdById,
            resourceOwnerId: fresh.resource.ownerUserId,
            linkedResourceOwnerId: fresh.linkedChildBookings[0]?.resource.ownerUserId ?? null,
            title: fresh.title,
            startsAt: fresh.startsAt.toISOString(),
            endsAt: fresh.endsAt ? fresh.endsAt.toISOString() : null,
            status: fresh.status,
            hideDetails: fresh.hideDetails,
          },
          { actorId: user.id, aggregateType: 'resource_booking', aggregateId: fresh.id },
        );
        return fresh;
      });

      return this.presenter.presentOne(updated, user, actor);
    } catch (err) {
      if (err instanceof UpdateConflictSignal) {
        const report = await this.presenter.buildConflictReport({
          candidateResourceIds: err.resourceIds,
          startsAt: err.startsAt,
          endsAt: err.endsAt,
          excludeBookingIds: err.excludeIds,
          actor,
        });
        throw bookingConflictException(report.conflicts, report.suggestedSlots);
      }
      if (isExclusionViolation(err) && conflictRef.current) {
        const ctx = conflictRef.current;
        const report = await this.presenter.buildConflictReport({
          candidateResourceIds: ctx.resourceIds,
          startsAt: ctx.startsAt,
          endsAt: ctx.endsAt,
          excludeBookingIds: ctx.excludeIds,
          actor,
        });
        throw bookingConflictException(report.conflicts, report.suggestedSlots);
      }
      throw err;
    }
  }
}
