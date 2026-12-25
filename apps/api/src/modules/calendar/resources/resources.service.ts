import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ErrorCode,
  RESOURCE_EVENTS,
  RESOURCE_LIMITS,
  type AuthUser,
  type CreateResourceBody,
  type ListResourcesQuery,
  type Resource,
  type UpdateResourceBody,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { CalendarAccessService } from '../calendar-access.service.js';
import { MeetingResourcesSyncService } from '../meetings/meeting-resources-sync.service.js';
import { serializationRetryError } from '../meetings/meetings-write.helpers.js';
import { CalendarRemindersService } from '../reminders/calendar-reminders.service.js';
import { ResourceTypesRepository } from '../resource-types/resource-types.repository.js';
import { assertActiveResourceOwner } from './resource-owner-check.helper.js';
import {
  cancelAndEmitResourceArchiveBookings,
  collectArchiveResourceLockIds,
  mapResourceToDto,
  repackResourceCapacityTx,
} from './resources-archive.helper.js';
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
    @Optional() private readonly meetingResourcesSync?: MeetingResourcesSyncService,
    @Optional() private readonly reminders?: CalendarRemindersService,
  ) {}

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
        return mapResourceToDto(
          row,
          row.ownerUserId ? (ownerMap.get(row.ownerUserId) ?? null) : null,
          activeCounts.get(row.id) ?? 0,
          canManage,
        );
      }),
    };
  }

  /** Создание ресурса (проверяет `manageResources` типа и `allowQuantityPool` под `FOR SHARE`). */
  async create(user: AuthUser, body: CreateResourceBody): Promise<Resource> {
    const actor = await this.access.resolveActor(user);
    const created = await this.txRunner.run(async (tx) => {
      if (typeof this.typesRepo.lockByIdsForShare === 'function') {
        await this.typesRepo.lockByIdsForShare([body.typeId], tx);
      }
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
      if ((await this.repo.countActive(tx)) >= RESOURCE_LIMITS.maxResources) {
        throw new DomainException(
          ErrorCode.VALIDATION_FAILED,
          'Достигнут лимит количества ресурсов в каталоге',
          { limit: RESOURCE_LIMITS.maxResources },
        );
      }
      if (body.ownerUserId) await assertActiveResourceOwner(this.users, body.ownerUserId, tx);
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
      const affectsApproval = type.requiresApproval && Boolean(row.ownerUserId);
      await this.events.emit(
        tx,
        RESOURCE_EVENTS.CHANGED,
        {
          resourceId: row.id,
          typeId: row.typeId,
          change: 'created',
          ...(affectsApproval ? { affectsApproval: true } : {}),
        },
        { actorId: user.id, aggregateType: 'resource', aggregateId: row.id },
      );
      return row;
    });
    const owner = created.ownerUserId
      ? ((await this.users.findRefs([created.ownerUserId]))[0] ?? null)
      : null;
    return mapResourceToDto(created, owner, 0, true);
  }

  /** Редактирование ресурса (запрещено для архивных; порядок локов `resource_types (FOR SHARE) → resources`). */
  async update(user: AuthUser, id: string, body: UpdateResourceBody): Promise<Resource> {
    const actor = await this.access.resolveActor(user);
    const [updated, activeNow] = await this.txRunner.runRetryable(async (tx) => {
      const preExisting = await this.repo.findById(id, tx);
      if (!preExisting) throw new DomainException(ErrorCode.NOT_FOUND, 'Ресурс не найден');
      if (typeof this.typesRepo.lockByIdsForShare === 'function') {
        await this.typesRepo.lockByIdsForShare([preExisting.typeId], tx);
      }
      const locked = await this.repo.lockByIdsForUpdate([id], tx);
      if (locked.length === 0) throw new DomainException(ErrorCode.NOT_FOUND, 'Ресурс не найден');
      const existing = await this.repo.findById(id, tx);
      if (!existing) throw new DomainException(ErrorCode.NOT_FOUND, 'Ресурс не найден');
      const type = await this.typesRepo.findById(existing.typeId, tx);
      if (!type) throw new DomainException(ErrorCode.NOT_FOUND, 'Тип ресурса не найден');
      // Права проверяем ДО архивного состояния (403 вместо 409-оракула скрытого архивного типа).
      if (!this.access.viewerFor(type.accessJson, actor).canManageResources) {
        throw new DomainException(ErrorCode.FORBIDDEN, 'Нет прав на редактирование этого ресурса');
      }
      if (existing.status === 'archived' || existing.archivedAt !== null) {
        throw new DomainException(ErrorCode.CONFLICT, 'Архивный ресурс нельзя редактировать');
      }
      if (type.archivedAt !== null) {
        throw new DomainException(ErrorCode.CONFLICT, 'Нельзя редактировать ресурс архивного типа');
      }

      if (body.quantity !== undefined) {
        if (body.quantity > 1 && !type.allowQuantityPool) {
          throw new DomainException(
            ErrorCode.RESOURCE_QUANTITY_NOT_ALLOWED,
            'Количественный пул отключён для этого типа ресурса',
          );
        }
        if (body.quantity < existing.quantity) {
          await repackResourceCapacityTx(this.repo, tx, id, body.quantity);
        }
      }

      if (body.ownerUserId && body.ownerUserId !== existing.ownerUserId) {
        await assertActiveResourceOwner(this.users, body.ownerUserId, tx);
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
      const ownerChanged =
        body.ownerUserId !== undefined && body.ownerUserId !== existing.ownerUserId;
      const affectsApproval = type.requiresApproval && ownerChanged;
      await this.events.emit(
        tx,
        RESOURCE_EVENTS.CHANGED,
        {
          resourceId: row.id,
          typeId: row.typeId,
          change: 'updated',
          ...(affectsApproval ? { affectsApproval: true } : {}),
        },
        { actorId: user.id, aggregateType: 'resource', aggregateId: row.id },
      );
      const counts = await this.repo.countActiveNowByResource([id], new Date(), tx);
      return [row, counts.get(id) ?? 0] as const;
    });

    const owner = updated.ownerUserId
      ? ((await this.users.findRefs([updated.ownerUserId]))[0] ?? null)
      : null;
    return mapResourceToDto(updated, owner, activeNow, true);
  }

  /** Архивация ресурса (409 при активных/будущих бронях без `cancelFutureBookings: true`). */
  async archive(user: AuthUser, id: string, cancelFutureBookings = false): Promise<Resource> {
    const actor = await this.access.resolveActor(user);
    const updated = await this.txRunner.runRetryable(
      async (tx) => {
        const now = new Date();
        // Собираем смежные ресурсы (родители и дочерние брони) и блокируем все единым `ORDER BY id ASC FOR UPDATE`.
        const preFuture = cancelFutureBookings
          ? await this.repo.findActiveFutureBookings(id, now, tx)
          : [];
        const preLockIds = collectArchiveResourceLockIds(id, preFuture);
        const locked = await this.repo.lockByIdsForUpdate(preLockIds, tx);
        if (!locked.some((r) => r.id === id)) {
          throw new DomainException(ErrorCode.NOT_FOUND, 'Ресурс не найден');
        }
        const existing = await this.repo.findById(id, tx);
        if (!existing) throw new DomainException(ErrorCode.NOT_FOUND, 'Ресурс не найден');
        const type = await this.typesRepo.findById(existing.typeId, tx);
        if (!type || !this.access.viewerFor(type.accessJson, actor).canManageResources) {
          throw new DomainException(ErrorCode.FORBIDDEN, 'Нет прав на архивацию этого ресурса');
        }

        const activeFuture = await this.repo.findActiveFutureBookings(id, now, tx);
        if (activeFuture.length > 0 && !cancelFutureBookings) {
          throw new DomainException(
            ErrorCode.RESOURCE_HAS_ACTIVE_BOOKINGS,
            'У ресурса есть активные или будущие бронирования',
            { activeCount: activeFuture.length },
          );
        }

        if (activeFuture.length > 0) {
          const preSet = new Set(preLockIds);
          const actualLockIds = collectArchiveResourceLockIds(id, activeFuture);
          if (actualLockIds.some((rid) => !preSet.has(rid))) {
            throw serializationRetryError();
          }
          await cancelAndEmitResourceArchiveBookings({
            repo: this.repo,
            events: this.events,
            tx,
            existing,
            activeFuture,
            actorId: user.id,
            meetingResourcesSync: this.meetingResourcesSync,
            reminders: this.reminders,
          });
        }

        const row = await this.repo.update(id, { status: 'archived', archivedAt: now }, tx);
        const affectsApproval =
          type.requiresApproval && (Boolean(existing.ownerUserId) || activeFuture.length > 0);
        await this.events.emit(
          tx,
          RESOURCE_EVENTS.CHANGED,
          {
            resourceId: row.id,
            typeId: row.typeId,
            change: 'archived',
            ...(affectsApproval ? { affectsApproval: true } : {}),
          },
          { actorId: user.id, aggregateType: 'resource', aggregateId: row.id },
        );
        return row;
      },
      { attempts: 4 },
    );

    const owner = updated.ownerUserId
      ? ((await this.users.findRefs([updated.ownerUserId]))[0] ?? null)
      : null;
    return mapResourceToDto(updated, owner, 0, true);
  }
}
