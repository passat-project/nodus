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
import { BookingPresenterService } from './booking-presenter.service.js';
import { ResourceBookingsRepository } from './resource-bookings.repository.js';

/**
 * Сервис переходов жизненного цикла бронирований (#470, Р3/Р7):
 * - `decide` (`approve` / `reject` по матрице прав Р7);
 * - `returnBooking` (`confirmed && startsAt <= now()`, `GREATEST(now(), startsAt + 1m)`);
 * - `cancel` (`scope: 'this' | 'following' | 'all'`, синхронная отмена дочерней брони).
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
    const updated = await this.txRunner.run(async (tx) => {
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
      const child = current.linkedChildBookings[0] ?? null;
      const allowed = this.access.canDecide({
        actor,
        viewer,
        resourceOwnerId: current.resource.ownerUserId,
        linkedResourceOwnerId: child?.resource.ownerUserId ?? null,
      });
      if (!allowed) throw new DomainException(ErrorCode.FORBIDDEN, 'Нет прав на согласование');

      const nextStatus = body.decision === 'approve' ? 'confirmed' : 'rejected';
      const now = new Date();
      const fresh = await this.bookingsRepo.updateBooking(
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
        await this.bookingsRepo.updateBooking(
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
      await this.events.emit(
        tx,
        RESOURCE_EVENTS.BOOKING_STATUS_CHANGED,
        {
          bookingId: fresh.id,
          seriesId: fresh.seriesId,
          resourceId: fresh.resourceId,
          resourceName: fresh.resource.name,
          typeId: fresh.resource.typeId,
          holderUserId: fresh.holderUserId,
          createdById: fresh.createdById,
          resourceOwnerId: fresh.resource.ownerUserId,
          linkedResourceOwnerId: child?.resource.ownerUserId ?? null,
          title: fresh.title,
          startsAt: fresh.startsAt.toISOString(),
          endsAt: fresh.endsAt ? fresh.endsAt.toISOString() : null,
          status: nextStatus,
          fromStatus: 'pending',
          toStatus: nextStatus,
          decidedById: user.id,
          reason: body.reason ?? null,
          hideDetails: fresh.hideDetails,
        },
        { actorId: user.id, aggregateType: 'resource_booking', aggregateId: fresh.id },
      );
      return fresh;
    });
    return this.presenter.presentOne(updated, user, actor);
  }

  /** Досрочный возврат ресурса («Вернуть»; только `confirmed && startsAt <= now()`, Р3/Р7). */
  async returnBooking(user: AuthUser, id: string): Promise<ResourceBooking> {
    const actor = await this.access.resolveActor(user);
    const updated = await this.txRunner.run(async (tx) => {
      const current = await this.bookingsRepo.findById(id, tx);
      if (!current) throw new DomainException(ErrorCode.NOT_FOUND, 'Бронирование не найдено');
      if (current.linkedParentBookingId !== null) {
        throw new DomainException(
          ErrorCode.RESOURCE_LINKED_BOOKING_MANAGED_BY_PARENT,
          'Возврат выполняется по родительскому бронированию',
        );
      }
      const viewer = this.access.viewerFor(current.resource.type.accessJson, actor);
      const child = current.linkedChildBookings[0] ?? null;
      const canReturn = this.access.canSeeDetails({
        actor,
        viewer,
        holderUserId: current.holderUserId,
        createdById: current.createdById,
        resourceOwnerId: current.resource.ownerUserId,
        linkedResourceOwnerId: child?.resource.ownerUserId ?? null,
      });
      if (!canReturn) throw new DomainException(ErrorCode.FORBIDDEN, 'Нет прав на возврат ресурса');

      const now = new Date();
      if (current.status !== 'confirmed' || current.startsAt.getTime() > now.getTime()) {
        throw new DomainException(
          ErrorCode.RESOURCE_BOOKING_INVALID_STATE,
          'Вернуть можно только начавшееся подтверждённое бронирование',
        );
      }

      const minEnd = new Date(current.startsAt.getTime() + 60_000);
      const closedEnd = now > minEnd ? now : minEnd;
      const fresh = await this.bookingsRepo.updateBooking(
        current.id,
        { status: 'returned', endsAt: closedEnd, returnedAt: now, returnedById: user.id },
        tx,
      );
      if (child) {
        await this.bookingsRepo.updateBooking(
          child.id,
          { status: 'returned', endsAt: closedEnd, returnedAt: now, returnedById: user.id },
          tx,
        );
      }
      await this.events.emit(
        tx,
        RESOURCE_EVENTS.BOOKING_STATUS_CHANGED,
        {
          bookingId: fresh.id,
          seriesId: fresh.seriesId,
          resourceId: fresh.resourceId,
          resourceName: fresh.resource.name,
          typeId: fresh.resource.typeId,
          holderUserId: fresh.holderUserId,
          createdById: fresh.createdById,
          resourceOwnerId: fresh.resource.ownerUserId,
          linkedResourceOwnerId: child?.resource.ownerUserId ?? null,
          title: fresh.title,
          startsAt: fresh.startsAt.toISOString(),
          endsAt: closedEnd.toISOString(),
          status: 'returned',
          fromStatus: 'confirmed',
          toStatus: 'returned',
          hideDetails: fresh.hideDetails,
        },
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
    const updated = await this.txRunner.run(async (tx) => {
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
      const viewer = this.access.viewerFor(current.resource.type.accessJson, actor);
      const child = current.linkedChildBookings[0] ?? null;
      const canCancel = this.access.canSeeDetails({
        actor,
        viewer,
        holderUserId: current.holderUserId,
        createdById: current.createdById,
        resourceOwnerId: current.resource.ownerUserId,
        linkedResourceOwnerId: child?.resource.ownerUserId ?? null,
      });
      if (!canCancel) throw new DomainException(ErrorCode.FORBIDDEN, 'Нет прав на отмену брони');

      const targets =
        scope !== 'this' && current.seriesId
          ? await this.bookingsRepo.findSeriesTargets(
              current.seriesId,
              scope === 'following' ? current.startsAt : null,
              new Date(),
              tx,
            )
          : [current];

      await this.resourcesRepo.cancelBookingsWithChildren(
        targets.map((t) => t.id),
        tx,
      );
      const fresh = (await this.bookingsRepo.findById(current.id, tx))!;
      await this.events.emit(
        tx,
        RESOURCE_EVENTS.BOOKING_CANCELLED,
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
          linkedResourceOwnerId: child?.resource.ownerUserId ?? null,
          title: fresh.title,
          startsAt: fresh.startsAt.toISOString(),
          endsAt: fresh.endsAt ? fresh.endsAt.toISOString() : null,
          status: 'cancelled',
          cancelledById: user.id,
          reason: body.reason ?? null,
          hideDetails: fresh.hideDetails,
        },
        { actorId: user.id, aggregateType: 'resource_booking', aggregateId: fresh.id },
      );
      return fresh;
    });
    return this.presenter.presentOne(updated, user, actor);
  }
}
