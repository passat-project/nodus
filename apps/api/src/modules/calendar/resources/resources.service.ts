import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  ErrorCode,
  RESOURCE_EVENTS,
  type AuthUser,
  type CreateResourceBody,
  type ListResourcesQuery,
  type Resource,
  type UpdateResourceBody,
  type UserRef,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import type { Resource as PrismaResource } from '../../../generated/prisma/client.js';
import { CalendarAccessService } from '../calendar-access.service.js';
import { repackIntervals } from '../bookings/booking-conflict.helpers.js';
import { ResourceTypesRepository } from '../resource-types/resource-types.repository.js';
import { ResourcesRepository } from './resources.repository.js';

/**
 * Сервис каталога конкретных ресурсов (`Календарь → Ресурсы`, #470, Р2/Р3/Р7).
 * Контролирует per-type право `manageResources` / `calendar.manage_all`, запрет смены типа,
 * переупаковку слотов при уменьшении `quantity` и безопасную архивацию с активными бронями.
 */
@Injectable()
export class ResourcesService {
  constructor(
    private readonly repo: ResourcesRepository,
    private readonly typesRepo: ResourceTypesRepository,
    private readonly access: CalendarAccessService,
    private readonly txRunner: TransactionRunner,
    private readonly events: EventBus,
    @Inject(USER_PROFILE_READER) private readonly users: UserProfileReader,
  ) {}

  /** Преобразует запись Prisma в DTO `Resource` с `owner`, `availableNow` и `canManage`. */
  private toDto(
    row: PrismaResource,
    owner: UserRef | null,
    activeBookingsCount: number,
    canManage: boolean,
  ): Resource {
    return {
      id: row.id,
      typeId: row.typeId,
      name: row.name,
      subtitle: row.subtitle,
      description: row.description,
      color: row.color,
      quantity: row.quantity,
      ownerUserId: row.ownerUserId,
      owner,
      status: row.status as Resource['status'],
      statusReason: row.statusReason,
      unavailableUntil: row.unavailableUntil ? row.unavailableUntil.toISOString() : null,
      archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
      sortOrder: row.sortOrder,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      activeBookingsCount,
      availableNow: Math.max(0, row.quantity - activeBookingsCount),
      canManage,
    };
  }

  /** Список ресурсов компании с расчётом текущей занятости и прав редактирования. */
  async list(user: AuthUser, query: ListResourcesQuery): Promise<{ items: Resource[] }> {
    const [rows, types, actor] = await Promise.all([
      this.repo.findAll({
        typeId: query.typeId,
        status: query.status,
        ownerUserId: query.ownerUserId,
        includeArchived: query.includeArchived ?? false,
      }),
      this.typesRepo.findAll({ includeArchived: true }),
      this.access.resolveActor(user),
    ]);
    const typeMap = new Map(types.map((t) => [t.id, t]));
    const ownerIds = [
      ...new Set(rows.map((r) => r.ownerUserId).filter((v): v is string => Boolean(v))),
    ];
    const [ownerRefs, activeCounts] = await Promise.all([
      ownerIds.length > 0 ? this.users.findRefs(ownerIds) : Promise.resolve([]),
      this.repo.countActiveNowByResource(
        rows.map((r) => r.id),
        new Date(),
      ),
    ]);
    const ownerMap = new Map(ownerRefs.map((u) => [u.id, u]));

    return {
      items: rows.map((row) => {
        const type = typeMap.get(row.typeId);
        const canManage = type
          ? this.access.viewerFor(type.accessJson, actor).canManageResources
          : actor.canManageAll;
        return this.toDto(
          row,
          row.ownerUserId ? (ownerMap.get(row.ownerUserId) ?? null) : null,
          activeCounts.get(row.id) ?? 0,
          canManage,
        );
      }),
    };
  }

  /** Создание ресурса (проверяет `manageResources` типа и `allowQuantityPool`). */
  async create(user: AuthUser, body: CreateResourceBody): Promise<Resource> {
    const actor = await this.access.resolveActor(user);
    const created = await this.txRunner.run(async (tx) => {
      const type = await this.typesRepo.findById(body.typeId, tx);
      if (!type || type.archivedAt !== null) {
        throw new DomainException(ErrorCode.NOT_FOUND, 'Тип ресурса не найден или архивирован');
      }
      if (!this.access.viewerFor(type.accessJson, actor).canManageResources) {
        throw new DomainException(
          ErrorCode.FORBIDDEN,
          'Нет прав на добавление ресурсов этого типа',
        );
      }
      const quantity = body.quantity ?? 1;
      if (quantity > 1 && !type.allowQuantityPool) {
        throw new DomainException(
          ErrorCode.RESOURCE_QUANTITY_NOT_ALLOWED,
          'Количественный пул отключён для этого типа ресурса',
        );
      }
      const row = await this.repo.create(
        {
          id: randomUUID(),
          typeId: type.id,
          name: body.name.trim(),
          subtitle: body.subtitle ?? null,
          description: body.description ?? null,
          color: body.color ?? null,
          quantity,
          ownerUserId: body.ownerUserId ?? null,
          status: body.status ?? 'available',
          statusReason: body.statusReason ?? null,
          unavailableUntil: body.unavailableUntil ? new Date(body.unavailableUntil) : null,
          sortOrder: body.sortOrder ?? 100,
          createdById: user.id,
        },
        tx,
      );
      await this.events.emit(
        tx,
        RESOURCE_EVENTS.CHANGED,
        { resourceId: row.id, typeId: row.typeId, change: 'created' },
        { actorId: user.id, aggregateType: 'resource', aggregateId: row.id },
      );
      return row;
    });
    const owner = created.ownerUserId
      ? ((await this.users.findRefs([created.ownerUserId]))[0] ?? null)
      : null;
    return this.toDto(created, owner, 0, true);
  }

  /** Редактирование ресурса (включая переупаковку слотов при уменьшении `quantity`, Р3). */
  async update(user: AuthUser, id: string, body: UpdateResourceBody): Promise<Resource> {
    const actor = await this.access.resolveActor(user);
    const [updated, activeNow] = await this.txRunner.runRetryable(async (tx) => {
      const locked = await this.repo.lockByIdsForUpdate([id], tx);
      if (locked.length === 0) throw new DomainException(ErrorCode.NOT_FOUND, 'Ресурс не найден');
      const existing = await this.repo.findById(id, tx);
      if (!existing) throw new DomainException(ErrorCode.NOT_FOUND, 'Ресурс не найден');
      const type = await this.typesRepo.findById(existing.typeId, tx);
      if (!type) throw new DomainException(ErrorCode.NOT_FOUND, 'Тип ресурса не найден');
      if (!this.access.viewerFor(type.accessJson, actor).canManageResources) {
        throw new DomainException(ErrorCode.FORBIDDEN, 'Нет прав на редактирование этого ресурса');
      }

      if (body.quantity !== undefined) {
        if (body.quantity > 1 && !type.allowQuantityPool) {
          throw new DomainException(
            ErrorCode.RESOURCE_QUANTITY_NOT_ALLOWED,
            'Количественный пул отключён для этого типа ресурса',
          );
        }
        if (body.quantity < existing.quantity) {
          const activeFuture = await this.repo.findActiveFutureBookings(id, new Date(), tx);
          const { requiredLanes, assignments } = repackIntervals(activeFuture);
          if (requiredLanes > body.quantity) {
            throw new DomainException(
              ErrorCode.RESOURCE_CAPACITY_IN_USE,
              'Нельзя уменьшить количество: в пике одновременно занято больше единиц',
              { requiredLanes, requestedQuantity: body.quantity },
            );
          }
          await this.repo.applySlotRepack(assignments, tx);
        }
      }

      const row = await this.repo.update(
        id,
        {
          ...(body.name !== undefined ? { name: body.name.trim() } : {}),
          ...(body.subtitle !== undefined ? { subtitle: body.subtitle } : {}),
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.color !== undefined ? { color: body.color } : {}),
          ...(body.quantity !== undefined ? { quantity: body.quantity } : {}),
          ...(body.ownerUserId !== undefined ? { ownerUserId: body.ownerUserId } : {}),
          ...(body.status !== undefined ? { status: body.status } : {}),
          ...(body.statusReason !== undefined ? { statusReason: body.statusReason } : {}),
          ...(body.unavailableUntil !== undefined
            ? { unavailableUntil: body.unavailableUntil ? new Date(body.unavailableUntil) : null }
            : {}),
          ...(body.sortOrder !== undefined ? { sortOrder: body.sortOrder } : {}),
        },
        tx,
      );
      await this.events.emit(
        tx,
        RESOURCE_EVENTS.CHANGED,
        { resourceId: row.id, typeId: row.typeId, change: 'updated' },
        { actorId: user.id, aggregateType: 'resource', aggregateId: row.id },
      );
      const counts = await this.repo.countActiveNowByResource([id], new Date(), tx);
      return [row, counts.get(id) ?? 0] as const;
    });

    const owner = updated.ownerUserId
      ? ((await this.users.findRefs([updated.ownerUserId]))[0] ?? null)
      : null;
    return this.toDto(updated, owner, activeNow, true);
  }

  /** Архивация ресурса (409 при активных/будущих бронях без `cancelFutureBookings: true`). */
  async archive(user: AuthUser, id: string, cancelFutureBookings = false): Promise<Resource> {
    const actor = await this.access.resolveActor(user);
    const updated = await this.txRunner.runRetryable(async (tx) => {
      const locked = await this.repo.lockByIdsForUpdate([id], tx);
      if (locked.length === 0) throw new DomainException(ErrorCode.NOT_FOUND, 'Ресурс не найден');
      const existing = await this.repo.findById(id, tx);
      if (!existing) throw new DomainException(ErrorCode.NOT_FOUND, 'Ресурс не найден');
      const type = await this.typesRepo.findById(existing.typeId, tx);
      if (!type || !this.access.viewerFor(type.accessJson, actor).canManageResources) {
        throw new DomainException(ErrorCode.FORBIDDEN, 'Нет прав на архивацию этого ресурса');
      }

      const activeFuture = await this.repo.findActiveFutureBookings(id, new Date(), tx);
      if (activeFuture.length > 0 && !cancelFutureBookings) {
        throw new DomainException(
          ErrorCode.RESOURCE_HAS_ACTIVE_BOOKINGS,
          'У ресурса есть активные или будущие бронирования',
          { activeCount: activeFuture.length },
        );
      }

      if (activeFuture.length > 0) {
        await this.repo.cancelBookingsWithChildren(
          activeFuture.map((b) => b.id),
          tx,
        );
        for (const b of activeFuture) {
          if (b.linkedParentBookingId !== null) continue;
          await this.events.emit(
            tx,
            RESOURCE_EVENTS.BOOKING_CANCELLED,
            {
              bookingId: b.id,
              resourceId: existing.id,
              resourceName: existing.name,
              typeId: existing.typeId,
              holderUserId: b.holderUserId,
              createdById: b.createdById,
              resourceOwnerId: existing.ownerUserId,
              title: b.title,
              startsAt: b.startsAt.toISOString(),
              endsAt: b.endsAt ? b.endsAt.toISOString() : null,
              status: 'cancelled',
              cancelledById: user.id,
              hideDetails: b.hideDetails,
            },
            { actorId: user.id, aggregateType: 'resource_booking', aggregateId: b.id },
          );
        }
      }

      const row = await this.repo.update(id, { status: 'archived', archivedAt: new Date() }, tx);
      await this.events.emit(
        tx,
        RESOURCE_EVENTS.CHANGED,
        { resourceId: row.id, typeId: row.typeId, change: 'archived' },
        { actorId: user.id, aggregateType: 'resource', aggregateId: row.id },
      );
      return row;
    });

    const owner = updated.ownerUserId
      ? ((await this.users.findRefs([updated.ownerUserId]))[0] ?? null)
      : null;
    return this.toDto(updated, owner, 0, true);
  }
}
