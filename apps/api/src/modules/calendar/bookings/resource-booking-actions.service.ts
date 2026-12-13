import { Injectable } from '@nestjs/common';
import {
  ErrorCode,
  RESOURCE_EVENTS,
  type AuthUser,
  type CancelResourceBookingBody,
  type DecideResourceBookingBody,
  type ResourceBooking,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { CalendarAccessService } from '../calendar-access.service.js';
import { ResourcesRepository } from '../resources/resources.repository.js';
import {
  assertCanManageTargets,
  buildBookingCancelledPayload,
  buildBookingStatusChangedPayload,
} from './booking-events.helper.js';
import { BookingPresenterService } from './booking-presenter.service.js';
import { ResourceBookingsRepository, activeChildOf } from './resource-bookings.repository.js';

/**
 * Сервис переходов жизненного цикла бронирований (#470, Р3/Р7):
 * - `decide` (`approve` / `reject` по матрице прав Р7 с `FOR UPDATE` от TOCTOU);
 * - `returnBooking` (`confirmed && startsAt <= now()`, `GREATEST(now(), startsAt + 1m)`);
 * - `cancel` (`scope: 'this' | 'following' | 'all'`, проверка прав на каждое вхождение серии).
 */
@Injectable()
export class ResourceBookingActionsService {
  constructor(
    private readonly bookingsRepo: ResourceBookingsRepository,
    private readonly resourcesRepo: ResourcesRepository,
    private readonly access: CalendarAccessService,
    private readonly presenter: BookingPresenterService,
    private readonly txRunner: TransactionRunner,
    private readonly events: EventBus,
  ) {}

  /** Согласование или отклонение заявки (`POST /resources/bookings/:id/decide`, Р7). */
  async decide(
    user: AuthUser,
    id: string,
    body: DecideResourceBookingBody,
  ): Promise<ResourceBooking> {
    const actor = await this.access.resolveActor(user);
    const updated = await this.txRunner.runRetryable(async (tx) => {
      const initial = await this.bookingsRepo.findById(id, tx);
      if (!initial) throw new DomainException(ErrorCode.NOT_FOUND, 'Бронирование не найдено');
      const initialChild = activeChildOf(initial);
      await this.bookingsRepo.lockBookingsForUpdate(
        initialChild ? [initial.id, initialChild.id] : [initial.id],
        tx,
      );
      const current = await this.bookingsRepo.findById(id, tx);
      if (!current) throw new DomainException(ErrorCode.NOT_FOUND, 'Бронирование не найдено');
      if (current.linkedParentBookingId !== null) {
        throw new DomainException(
          ErrorCode.RESOURCE_LINKED_BOOKING_MANAGED_BY_PARENT,
          'Согласование выполняется по родительскому бронированию',
        );
      }
      if (current.status !== 'pending') {
        throw new DomainException(
          ErrorCode.RESOURCE_BOOKING_INVALID_STATE,
          'Решение можно принять только для заявки в ожидании подтверждения',
        );
      }
      const viewer = this.access.viewerFor(current.resource.type.accessJson, actor);
      const child = activeChildOf(current);
      const linkedViewer = child
        ? this.access.viewerFor(child.resource.type.accessJson, actor)
        : null;
      const allowed = this.access.canDecide({
        actor,
        viewer,
        resourceOwnerId: current.resource.ownerUserId,
        linkedResourceOwnerId: child?.resource.ownerUserId ?? null,
        requiresApproval: current.resource.type.requiresApproval,
        linkedRequiresApproval: child?.resource.type.requiresApproval ?? false,
        linkedViewer,
      });
      if (!allowed) throw new DomainException(ErrorCode.FORBIDDEN, 'Нет прав на согласование');

      const nextStatus = body.decision === 'approve' ? 'confirmed' : 'rejected';
      const now = new Date();
      await this.bookingsRepo.updateBookingLight(
        current.id,
        {
          status: nextStatus,
          decidedById: user.id,
          decidedAt: now,
          decisionReason: body.reason ?? null,
        },
        tx,
      );
      if (child) {
        await this.bookingsRepo.updateBookingLight(
          child.id,
          {
            status: nextStatus,
            decidedById: user.id,
            decidedAt: now,
            decisionReason: body.reason ?? null,
          },
          tx,
        );
      }
      const fresh = (await this.bookingsRepo.findById(current.id, tx))!;
      await this.events.emit(
        tx,
        RESOURCE_EVENTS.BOOKING_STATUS_CHANGED,
        buildBookingStatusChangedPayload(fresh, {
          linkedResourceOwnerId: child?.resource.ownerUserId ?? null,
          fromStatus: 'pending',
          toStatus: nextStatus,
          decidedById: user.id,
          reason: body.reason ?? null,
        }),
        { actorId: user.id, aggregateType: 'resource_booking', aggregateId: fresh.id },
      );
      return fresh;
    });
    return this.presenter.presentOne(updated, user, actor);
  }

  /** Досрочный возврат ресурса («Вернуть»; только `confirmed && startsAt <= now()`, Р3/Р7). */
  async returnBooking(user: AuthUser, id: string): Promise<ResourceBooking> {
    const actor = await this.access.resolveActor(user);
    const updated = await this.txRunner.runRetryable(async (tx) => {
      const initial = await this.bookingsRepo.findById(id, tx);
      if (!initial) throw new DomainException(ErrorCode.NOT_FOUND, 'Бронирование не найдено');
      const initialChild = activeChildOf(initial);
      await this.bookingsRepo.lockBookingsForUpdate(
        initialChild ? [initial.id, initialChild.id] : [initial.id],
        tx,
      );
      const current = await this.bookingsRepo.findById(id, tx);
      if (!current) throw new DomainException(ErrorCode.NOT_FOUND, 'Бронирование не найдено');
      if (current.linkedParentBookingId !== null) {
        throw new DomainException(
          ErrorCode.RESOURCE_LINKED_BOOKING_MANAGED_BY_PARENT,
          'Возврат выполняется по родительскому бронированию',
        );
      }
      const viewer = this.access.viewerFor(current.resource.type.accessJson, actor);
      const child = activeChildOf(current);
      const canReturn = this.access.canManageBooking({
        actor,
        viewer,
        holderUserId: current.holderUserId,
        createdById: current.createdById,
        resourceOwnerId: current.resource.ownerUserId,
      });
      if (!canReturn) throw new DomainException(ErrorCode.FORBIDDEN, 'Нет прав на возврат ресурса');

      const now = new Date();
      if (
        current.status !== 'confirmed' ||
        current.startsAt.getTime() > now.getTime() ||
        (current.endsAt !== null && current.endsAt.getTime() <= now.getTime())
      ) {
        throw new DomainException(
          ErrorCode.RESOURCE_BOOKING_INVALID_STATE,
          'Вернуть можно только активное начавшееся бронирование',
        );
      }

      const minEnd = new Date(current.startsAt.getTime() + 60_000);
      const rawEnd = now > minEnd ? now : minEnd;
      const closedEnd =
        current.endsAt !== null && rawEnd.getTime() > current.endsAt.getTime()
          ? current.endsAt
          : rawEnd;
      await this.bookingsRepo.updateBookingLight(
        current.id,
        { status: 'returned', endsAt: closedEnd, returnedAt: now, returnedById: user.id },
        tx,
      );
      if (child) {
        await this.bookingsRepo.updateBookingLight(
          child.id,
          { status: 'returned', endsAt: closedEnd, returnedAt: now, returnedById: user.id },
          tx,
        );
      }
      const fresh = (await this.bookingsRepo.findById(current.id, tx))!;
      await this.events.emit(
        tx,
        RESOURCE_EVENTS.BOOKING_STATUS_CHANGED,
        buildBookingStatusChangedPayload(fresh, {
          linkedResourceOwnerId: child?.resource.ownerUserId ?? null,
          fromStatus: 'confirmed',
          toStatus: 'returned',
          endsAtIso: closedEnd.toISOString(),
        }),
        { actorId: user.id, aggregateType: 'resource_booking', aggregateId: fresh.id },
      );
      return fresh;
    });
    return this.presenter.presentOne(updated, user, actor);
  }

  /** Отмена бронирования или будущих вхождений серии (`POST /resources/bookings/:id/cancel`). */
  async cancel(
    user: AuthUser,
    id: string,
    body: CancelResourceBookingBody,
  ): Promise<ResourceBooking> {
    const actor = await this.access.resolveActor(user);
    const scope = body.scope ?? 'this';
    const updated = await this.txRunner.runRetryable(async (tx) => {
      const initial = await this.bookingsRepo.findById(id, tx);
      if (!initial) throw new DomainException(ErrorCode.NOT_FOUND, 'Бронирование не найдено');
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
      const lockIds: string[] = [];
      for (const t of preTargets) {
        lockIds.push(t.id);
        const c = activeChildOf(t);
        if (c) lockIds.push(c.id);
      }
      await this.bookingsRepo.lockBookingsForUpdate(lockIds, tx);

      const current = await this.bookingsRepo.findById(id, tx);
      if (!current) throw new DomainException(ErrorCode.NOT_FOUND, 'Бронирование не найдено');
      if (current.linkedParentBookingId !== null) {
        throw new DomainException(
          ErrorCode.RESOURCE_LINKED_BOOKING_MANAGED_BY_PARENT,
          'Связанная бронь отменяется через родительское бронирование',
        );
      }
      if (current.status !== 'pending' && current.status !== 'confirmed') {
        throw new DomainException(
          ErrorCode.RESOURCE_BOOKING_INVALID_STATE,
          'Бронирование уже завершено или отменено',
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

      // Проверяем права на КАЖДОЕ затрагиваемое вхождение серии (при `any_in_type` ресурсы могут различаться).
      assertCanManageTargets(targets, actor, this.access, 'Нет прав на отмену брони');

      const cancelledCount = await this.resourcesRepo.cancelBookingsWithChildren(
        targets.map((t) => t.id),
        tx,
      );
      if (cancelledCount === 0) {
        throw new DomainException(
          ErrorCode.RESOURCE_BOOKING_INVALID_STATE,
          'Бронирование уже завершено или отменено',
        );
      }
      const child = activeChildOf(current);
      const fresh = (await this.bookingsRepo.findById(current.id, tx))!;
      await this.events.emit(
        tx,
        RESOURCE_EVENTS.BOOKING_CANCELLED,
        buildBookingCancelledPayload(fresh, {
          occurrencesCount: targets.length,
          linkedResourceOwnerId: child?.resource.ownerUserId ?? null,
          cancelledById: user.id,
          reason: body.reason ?? null,
        }),
        { actorId: user.id, aggregateType: 'resource_booking', aggregateId: fresh.id },
      );
      return fresh;
    });
    return this.presenter.presentOne(updated, user, actor);
  }
}
