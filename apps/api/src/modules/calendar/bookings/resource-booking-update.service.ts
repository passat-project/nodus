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
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import { CalendarAccessService, parseResourceTypeForm } from '../calendar-access.service.js';
import { ResourceTypesRepository } from '../resource-types/resource-types.repository.js';
import { ResourcesRepository } from '../resources/resources.repository.js';
import {
  assertRequiredFormSlots,
  bookingConflictException,
  isExclusionViolation,
} from './booking-conflict.helpers.js';
import { assertCanManageTargets, buildBookingUpdatedPayload } from './booking-events.helper.js';
import { BookingPresenterService } from './booking-presenter.service.js';
import { groupBusyByResource } from './booking-slot-picker.helper.js';
import {
  applyPlannedUpdates,
  planTargetsSlots,
  resolveUpdateLinkedIntent,
} from './resource-booking-update.helper.js';
import { ResourceBookingsRepository, activeChildOf } from './resource-bookings.repository.js';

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
 * Поддерживает `scope: 'this' | 'following' | 'all'`, смену/снятие связанного ресурса (`withLinked`),
 * `FOR UPDATE`-блокировку ресурсов и броней, 2-фазный сдвиг серий вперёд и маскировку `409 conflicts`.
 */
@Injectable()
export class ResourceBookingUpdateService {
  constructor(
    private readonly bookingsRepo: ResourceBookingsRepository,
    private readonly resourcesRepo: ResourcesRepository,
    private readonly typesRepo: ResourceTypesRepository,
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
        const initial = await this.bookingsRepo.findById(id, tx);
        if (!initial) throw new DomainException(ErrorCode.NOT_FOUND, 'Бронирование не найдено');
        if (initial.linkedParentBookingId !== null) {
          throw new DomainException(
            ErrorCode.RESOURCE_LINKED_BOOKING_MANAGED_BY_PARENT,
            'Связанная бронь управляется через родительское бронирование',
          );
        }

        const now = new Date();
        const preTargets =
          scope !== 'this' && initial.seriesId
            ? await this.bookingsRepo.findSeriesTargets(
                initial.seriesId,
                initial.id,
                scope === 'following' ? initial.startsAt : null,
                now,
                tx,
              )
            : [initial];

        const targetResId = body.resourceId ?? initial.resourceId;
        const targetRes = await this.resourcesRepo.findById(targetResId, tx);
        if (!targetRes) throw new DomainException(ErrorCode.NOT_FOUND, 'Ресурс не найден');
        if (targetRes.typeId !== initial.resource.typeId) {
          throw new DomainException(
            ErrorCode.VALIDATION_FAILED,
            'Нельзя перенести бронирование на ресурс другого типа',
          );
        }
        const targetType = await this.typesRepo.findById(targetRes.typeId, tx);
        if (!targetType || targetType.archivedAt !== null) {
          throw new DomainException(ErrorCode.NOT_FOUND, 'Тип ресурса не найден или в архиве');
        }
        const targetViewer = this.access.viewerFor(targetType.accessJson, actor);
        if (
          body.resourceId &&
          body.resourceId !== initial.resourceId &&
          !targetViewer.canBook &&
          !targetViewer.canManageResources &&
          !actor.canManageAll
        ) {
          throw new DomainException(
            ErrorCode.FORBIDDEN,
            'Нет прав на перенос брони на этот ресурс',
          );
        }

        const linkedIntent = await resolveUpdateLinkedIntent({
          body,
          targetType,
          actor,
          access: this.access,
          typesRepo: this.typesRepo,
          resourcesRepo: this.resourcesRepo,
          tx,
        });

        // 1. Детерминированные FOR UPDATE локи: сперва ресурсы, затем брони (защита от TOCTOU и deadlock).
        const resLockIds = new Set<string>([targetResId]);
        const bookingLockIds: string[] = [];
        for (const item of preTargets) {
          resLockIds.add(item.resourceId);
          bookingLockIds.push(item.id);
          const c = activeChildOf(item);
          if (c) {
            resLockIds.add(c.resourceId);
            bookingLockIds.push(c.id);
          }
        }
        if (linkedIntent.mode === 'set') {
          for (const cid of linkedIntent.candidateIds) resLockIds.add(cid);
        }
        const lockedRows = await this.resourcesRepo.lockByIdsForUpdate([...resLockIds], tx);
        const lockedMap = new Map(lockedRows.map((r) => [r.id, r]));
        await this.bookingsRepo.lockBookingsForUpdate(bookingLockIds, tx);

        // 2. Перечитываем состояние ПОСЛЕ захвата локов (защита от гонок с cancel/archive/maintenance).
        const current = await this.bookingsRepo.findById(id, tx);
        if (!current) throw new DomainException(ErrorCode.NOT_FOUND, 'Бронирование не найдено');
        if (current.status !== 'pending' && current.status !== 'confirmed') {
          throw new DomainException(
            ErrorCode.RESOURCE_BOOKING_INVALID_STATE,
            'Нельзя редактировать завершённое или отменённое бронирование',
          );
        }
        const targets =
          scope !== 'this' && current.seriesId
            ? await this.bookingsRepo.findSeriesTargets(
                current.seriesId,
                current.id,
                scope === 'following' ? current.startsAt : null,
                now,
                tx,
              )
            : [current];

        // 3. Проверяем права на КАЖДОЕ вхождение серии (при `any_in_type` ресурсы/владельцы могут различаться).
        assertCanManageTargets(targets, actor, this.access, 'Нет прав на правку брони');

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

        // 4. Один запрос занятости на весь диапазон серии, исключая все изменяемые брони и их активных детей.
        const excludeIds: string[] = [];
        for (const t of targets) {
          excludeIds.push(t.id);
          const c = activeChildOf(t);
          if (c) excludeIds.push(c.id);
        }
        const checkResIds = [...resLockIds];
        const startDeltaMs =
          body.startsAt !== undefined ? Date.parse(body.startsAt) - current.startsAt.getTime() : 0;
        const firstStartMs = Math.min(
          targets[0]!.startsAt.getTime(),
          targets[0]!.startsAt.getTime() + startDeltaMs,
        );
        const busyRows = await this.bookingsRepo.findBusyInRange(
          checkResIds,
          new Date(firstStartMs - 86_400_000),
          null,
          excludeIds,
          tx,
        );
        const busyByRes = groupBusyByResource(busyRows);

        const planned = planTargetsSlots({
          targets,
          current,
          body,
          scope,
          targetResId,
          allowOpenEnded: targetType.allowOpenEnded,
          linkedIntent,
          lockedMap,
          busyByRes,
          onConflict: (startsAt, endsAt, resourceIds) => {
            conflictRef.current = { startsAt, endsAt, resourceIds, excludeIds };
            throw new UpdateConflictSignal(startsAt, endsAt, resourceIds, excludeIds);
          },
        });
        if (planned.length > 0) {
          const p0 = planned[0]!;
          conflictRef.current = {
            startsAt: p0.nextStart,
            endsAt: p0.nextEnd,
            resourceIds: checkResIds,
            excludeIds,
          };
        }

        await applyPlannedUpdates({
          bookingsRepo: this.bookingsRepo,
          tx,
          planned,
          targetResId,
          body,
          preparedCf,
        });

        const fresh = (await this.bookingsRepo.findById(current.id, tx))!;
        await this.events.emit(
          tx,
          RESOURCE_EVENTS.BOOKING_UPDATED,
          buildBookingUpdatedPayload(fresh, targets.length),
          { actorId: user.id, aggregateType: 'resource_booking', aggregateId: fresh.id },
        );
        return fresh;
      });

      return this.presenter.presentOne(updated, user, actor);
    } catch (err) {
      const ctx =
        err instanceof UpdateConflictSignal
          ? err
          : isExclusionViolation(err)
            ? conflictRef.current
            : null;
      if (ctx) {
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
