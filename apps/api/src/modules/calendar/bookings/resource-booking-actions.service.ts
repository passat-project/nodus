import { Injectable, Optional } from '@nestjs/common';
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
import {
  cleanupDetachedBookingsTx,
  lockResourcesAndMeetingEventsTx,
} from '../meetings/meeting-resources-detach.helper.js';
import { MeetingResourcesSyncService } from '../meetings/meeting-resources-sync.service.js';
import { serializationRetryError } from '../meetings/meetings-write.helpers.js';
import { CalendarRemindersService } from '../reminders/calendar-reminders.service.js';
import { ResourcesRepository } from '../resources/resources.repository.js';
import { hasUnlockedBookingTargets, lockSingleBookingTx } from './booking-approval.helper.js';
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
 * - `returnBooking` (`confirmed && endsAt === null && startsAt <= now()`, `GREATEST(now(), startsAt + 1m)`);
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
    @Optional() private readonly meetingResourcesSync?: MeetingResourcesSyncService,
    @Optional() private readonly reminders?: CalendarRemindersService,
  ) {}

  /** Согласование или отклонение заявки (`POST /resources/bookings/:id/decide`, Р7). */
  async decide(
    user: AuthUser,
    id: string,
    body: DecideResourceBookingBody,
  ): Promise<ResourceBooking> {
    const actor = await this.access.resolveActor(user);
    const updated = await this.txRunner.runRetryable(
      async (tx) => {
        const current = await lockSingleBookingTx({
          tx,
          id,
          bookingsRepo: this.bookingsRepo,
          resourcesRepo: this.resourcesRepo,
          meetingResourcesSync: this.meetingResourcesSync,
        });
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
        const decisionPatch = {
          status: nextStatus,
          decidedById: user.id,
          decidedAt: new Date(),
          decisionReason: body.reason ?? null,
        };
        await this.bookingsRepo.updateBookingLight(current.id, decisionPatch, tx);
        if (child) await this.bookingsRepo.updateBookingLight(child.id, decisionPatch, tx);
        const fresh = (await this.bookingsRepo.findById(current.id, tx))!;
        if (nextStatus === 'rejected') {
          await this.detachMeetingBookings(tx, [current], user.id, body.reason ?? null);
        }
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
      },
      { attempts: 4 },
    );
    return this.presenter.presentOne(updated, user, actor);
  }

  /** Возврат бессрочно выданного ресурса («Вернуть»; только `confirmed && endsAt === null && startsAt <= now()`, Р3/Р7). */
  async returnBooking(user: AuthUser, id: string): Promise<ResourceBooking> {
    const actor = await this.access.resolveActor(user);
    const updated = await this.txRunner.runRetryable(
      async (tx) => {
        const current = await lockSingleBookingTx({
          tx,
          id,
          bookingsRepo: this.bookingsRepo,
          resourcesRepo: this.resourcesRepo,
          meetingResourcesSync: this.meetingResourcesSync,
        });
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
        if (!canReturn)
          throw new DomainException(ErrorCode.FORBIDDEN, 'Нет прав на возврат ресурса');

        const now = new Date();
        if (
          current.status !== 'confirmed' ||
          current.endsAt !== null ||
          current.startsAt.getTime() > now.getTime()
        ) {
          throw new DomainException(
            ErrorCode.RESOURCE_BOOKING_INVALID_STATE,
            'Вернуть можно только активную бессрочную выдачу «До возврата»',
          );
        }

        const minEnd = new Date(current.startsAt.getTime() + 60_000);
        const closedEnd = now > minEnd ? now : minEnd;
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
        await this.reminders?.cancelForBookingsTx(tx, [current.id]);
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
      },
      { attempts: 4 },
    );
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
    const updated = await this.txRunner.runRetryable(
      async (tx) => {
        const initial = await this.bookingsRepo.findById(id, tx);
        if (!initial) throw new DomainException(ErrorCode.NOT_FOUND, 'Бронирование не найдено');
        const now = new Date();
        const preTargets = await this.resolveCancelTargets(initial, scope, now, tx);
        const locked = await lockResourcesAndMeetingEventsTx(
          tx,
          preTargets,
          this.resourcesRepo,
          this.meetingResourcesSync,
        );
        const lockIds = preTargets.flatMap((t) => {
          const c = activeChildOf(t);
          return c ? [t.id, c.id] : [t.id];
        });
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
        const targets = await this.resolveCancelTargets(current, scope, now, tx);
        if (
          hasUnlockedBookingTargets({
            lockedResourceIds: locked.resourceIds,
            lockedEventIds: locked.eventIds,
            lockedBookingIds: new Set(lockIds),
            targets,
          })
        ) {
          throw serializationRetryError();
        }

        // Проверяем права на КАЖДОЕ затрагиваемое вхождение серии (при `any_in_type` ресурсы могут различаться).
        assertCanManageTargets(targets, actor, this.access, 'Нет прав на отмену брони');

        const targetIds = targets.map((t) => t.id);
        const cancelledCount = await this.resourcesRepo.cancelBookingsWithChildren(targetIds, tx);
        if (cancelledCount === 0)
          throw new DomainException(
            ErrorCode.RESOURCE_BOOKING_INVALID_STATE,
            'Бронирование уже завершено или отменено',
          );
        await this.detachMeetingBookings(tx, targets, user.id, body.reason ?? null);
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
      },
      { attempts: 4 },
    );
    return this.presenter.presentOne(updated, user, actor);
  }

  /** Возвращает целевые брони серии для отмены (`this | following | all`). */
  private resolveCancelTargets(
    row: Parameters<typeof cleanupDetachedBookingsTx>[1][number],
    scope: 'this' | 'following' | 'all',
    now: Date,
    tx: Parameters<typeof cleanupDetachedBookingsTx>[0],
  ) {
    if (scope === 'this' || !row.seriesId) return Promise.resolve([row]);
    return this.bookingsRepo.findSeriesTargets(
      row.seriesId,
      row.id,
      scope === 'following' ? row.startsAt : null,
      now,
      tx,
    );
  }

  /** Снимает `booking_return_due` и отцепляет от встреч отменённые/отклонённые брони. */
  private detachMeetingBookings(
    tx: Parameters<typeof cleanupDetachedBookingsTx>[0],
    targets: Parameters<typeof cleanupDetachedBookingsTx>[1],
    actorId: string,
    reason: string | null,
  ) {
    return cleanupDetachedBookingsTx(
      tx,
      targets,
      actorId,
      reason,
      this.reminders,
      this.meetingResourcesSync,
    );
  }
}
