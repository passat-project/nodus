import { randomUUID } from 'node:crypto';
import { Inject, Injectable, forwardRef } from '@nestjs/common';
import {
  DEFAULT_RESOURCE_TYPE_ACCESS,
  ErrorCode,
  RESOURCE_EVENTS,
  RESOURCE_TYPE_LIMITS,
  formSlots,
  type AuthUser,
  type CreateResourceTypeBody,
  type ResourceAccessActor,
  type ResourceType,
  type UpdateResourceTypeBody,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import type {
  Prisma,
  ResourceType as PrismaResourceType,
} from '../../../generated/prisma/client.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import {
  CalendarAccessService,
  hasCalendarManageAll,
  hasWorkflowManage,
  parseResourceTypeForm,
} from '../calendar-access.service.js';
import {
  assertValidLinkedResourceType,
  assertValidResourceTypeForm,
  buildResourceTypeUpdateData,
  isUniqueViolation,
  lockResourceTypesTx,
  mapResourceTypeToDto,
} from './resource-type.mapper.js';
import { ResourceTypesRepository } from './resource-types.repository.js';

/**
 * Сервис управления типами ресурсов (`Автоматизация → Ресурсы`, #470, Р2/Р5/Р7).
 * Контролирует уникальность имён, целостность `linkedResourceTypeId`, запрет разрушающих
 * изменений (`RESOURCE_TYPE_IN_USE`) и синхронизацию `field_bindings` под `lockRegistry(tx)`.
 */
@Injectable()
export class ResourceTypesService {
  constructor(
    private readonly repo: ResourceTypesRepository,
    private readonly access: CalendarAccessService,
    private readonly txRunner: TransactionRunner,
    private readonly events: EventBus,
    @Inject(forwardRef(() => CUSTOM_FIELD_REGISTRY))
    private readonly cfRegistry: CustomFieldRegistry,
  ) {}

  /** Преобразует запись Prisma в контрактный DTO `ResourceType`. */
  private toDto(
    row: PrismaResourceType,
    resourcesCount: number,
    actor: ResourceAccessActor,
  ): ResourceType {
    return mapResourceTypeToDto(row, resourcesCount, this.access.viewerFor(row.accessJson, actor));
  }

  /** Список типов ресурсов (архивные доступны только `WORKFLOW_MANAGE`/`calendar.manage_all`). */
  async list(user: AuthUser, includeArchived = false): Promise<{ items: ResourceType[] }> {
    const canSeeArchived =
      includeArchived && (hasWorkflowManage(user) || hasCalendarManageAll(user));
    const [rows, counts, actor] = await Promise.all([
      this.repo.findAll({ includeArchived: canSeeArchived }),
      this.repo.countActiveResourcesByType(),
      this.access.resolveActor(user),
    ]);
    const sorted = [...rows].sort((a, b) => {
      if (a.code === 'meeting_rooms' && b.code !== 'meeting_rooms') return -1;
      if (b.code === 'meeting_rooms' && a.code !== 'meeting_rooms') return 1;
      return a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'ru');
    });
    return {
      items: sorted.map((row) => this.toDto(row, counts.get(row.id) ?? 0, actor)),
    };
  }

  /** Создание типа ресурса (`WORKFLOW_MANAGE`, канонический порядок: `cfRegistry → graphAdvisory`). */
  async create(user: AuthUser, body: CreateResourceTypeBody): Promise<ResourceType> {
    const actor = await this.access.resolveActor(user);
    const created = await this.txRunner.run(async (tx) => {
      const form = body.form ?? { fields: [] };
      const fieldIds = formSlots(form).map((s) => s.fieldId);
      if (fieldIds.length > 0) {
        await this.cfRegistry.lockRegistry(tx);
        await assertValidResourceTypeForm(form, this.cfRegistry, tx);
      }
      if (body.linkedResourceTypeId && typeof this.repo.lockGraphAdvisory === 'function') {
        await this.repo.lockGraphAdvisory(tx);
      }
      if ((await this.repo.countActive(tx)) >= RESOURCE_TYPE_LIMITS.maxTypes) {
        throw new DomainException(
          ErrorCode.VALIDATION_FAILED,
          'Достигнут лимит количества типов ресурсов',
          { limit: RESOURCE_TYPE_LIMITS.maxTypes },
        );
      }
      await assertValidLinkedResourceType(this.repo, null, body.linkedResourceTypeId, tx);
      const id = randomUUID();

      let row: PrismaResourceType;
      try {
        row = await this.repo.create(
          {
            id,
            name: body.name.trim(),
            icon: body.icon ?? 'Box',
            color: body.color ?? 'slate',
            defaultScale: body.defaultScale ?? 'day',
            allowOpenEnded: body.allowOpenEnded ?? false,
            allowQuantityPool: body.allowQuantityPool ?? false,
            requiresApproval: body.requiresApproval ?? false,
            linkedResourceTypeId: body.linkedResourceTypeId ?? null,
            linkedResourceOptional: body.linkedResourceOptional ?? true,
            formJson: form as unknown as Prisma.InputJsonValue,
            accessJson: (body.access ??
              DEFAULT_RESOURCE_TYPE_ACCESS) as unknown as Prisma.InputJsonValue,
            sortOrder: body.sortOrder ?? 100,
            customizedAt: new Date(),
            createdById: user.id,
          },
          tx,
        );
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw new DomainException(
            ErrorCode.RESOURCE_TYPE_NAME_TAKEN,
            'Тип с таким именем уже существует',
          );
        }
        throw err;
      }

      if (fieldIds.length > 0) {
        await this.cfRegistry.syncPlaceBindings({ kind: 'resource_type', id }, fieldIds, [], tx);
      }
      await this.events.emit(
        tx,
        RESOURCE_EVENTS.TYPE_CHANGED,
        {
          typeId: row.id,
          change: 'created',
          ...(row.requiresApproval ? { affectsApproval: true } : {}),
        },
        { actorId: user.id, aggregateType: 'resource_type', aggregateId: row.id },
      );
      return row;
    });
    return this.toDto(created, 0, actor);
  }

  /** Обновление типа ресурса (запрещено для архивного; порядок: `cfRegistry → graphAdvisory → resource_types FOR UPDATE`). */
  async update(user: AuthUser, id: string, body: UpdateResourceTypeBody): Promise<ResourceType> {
    const actor = await this.access.resolveActor(user);
    const [updated, counts] = await this.txRunner.run(async (tx) => {
      if (body.form !== undefined) await this.cfRegistry.lockRegistry(tx);
      await lockResourceTypesTx(
        this.repo,
        tx,
        [id, ...(body.linkedResourceTypeId ? [body.linkedResourceTypeId] : [])],
        body.linkedResourceTypeId !== undefined,
      );
      const existing = await this.repo.findById(id, tx);
      if (!existing) throw new DomainException(ErrorCode.NOT_FOUND, 'Тип ресурса не найден');
      if (existing.archivedAt !== null) {
        throw new DomainException(ErrorCode.CONFLICT, 'Архивный тип ресурса нельзя редактировать');
      }

      if (body.linkedResourceTypeId !== undefined) {
        await assertValidLinkedResourceType(this.repo, id, body.linkedResourceTypeId, tx);
      }
      if (body.allowQuantityPool === false && (await this.repo.hasPoolResources(id, tx))) {
        throw new DomainException(
          ErrorCode.RESOURCE_TYPE_IN_USE,
          'Нельзя отключить пул количества: у типа есть ресурсы с количеством больше 1',
        );
      }
      if (body.allowOpenEnded === false && (await this.repo.hasActiveOpenEndedBookings(id, tx))) {
        throw new DomainException(
          ErrorCode.RESOURCE_TYPE_IN_USE,
          'Нельзя отключить бессрочную выдачу: есть активные выдачи «До возврата»',
        );
      }

      if (body.form !== undefined) {
        await assertValidResourceTypeForm(body.form, this.cfRegistry, tx);
        const prevIds = new Set(
          formSlots(parseResourceTypeForm(existing.formJson)).map((s) => s.fieldId),
        );
        const nextIds = formSlots(body.form).map((s) => s.fieldId);
        const nextSet = new Set(nextIds);
        const removed = [...prevIds].filter((fid) => !nextSet.has(fid));
        await this.cfRegistry.syncPlaceBindings(
          { kind: 'resource_type', id },
          nextIds,
          removed,
          tx,
        );
      }

      let row: PrismaResourceType;
      try {
        row = await this.repo.update(
          id,
          buildResourceTypeUpdateData(body, existing.customizedAt),
          tx,
        );
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw new DomainException(
            ErrorCode.RESOURCE_TYPE_NAME_TAKEN,
            'Тип с таким именем уже существует',
          );
        }
        throw err;
      }

      const affectsApproval =
        (body.requiresApproval !== undefined &&
          body.requiresApproval !== existing.requiresApproval) ||
        (body.access !== undefined && (existing.requiresApproval || row.requiresApproval));
      await this.events.emit(
        tx,
        RESOURCE_EVENTS.TYPE_CHANGED,
        {
          typeId: id,
          change: 'updated',
          ...(affectsApproval ? { affectsApproval: true } : {}),
        },
        { actorId: user.id, aggregateType: 'resource_type', aggregateId: id },
      );
      const countMap = await this.repo.countActiveResourcesByType(tx);
      return [row, countMap] as const;
    });
    return this.toDto(updated, counts.get(id) ?? 0, actor);
  }

  /** Архивация типа ресурса (запрещена при активных ресурсах или входящих ссылках `linkedResourceTypeId`). */
  async archive(user: AuthUser, id: string): Promise<ResourceType> {
    const actor = await this.access.resolveActor(user);
    const updated = await this.txRunner.run(async (tx) => {
      await lockResourceTypesTx(this.repo, tx, [id], true);
      const existing = await this.repo.findById(id, tx);
      if (!existing) throw new DomainException(ErrorCode.NOT_FOUND, 'Тип ресурса не найден');
      if (existing.code === 'meeting_rooms') {
        throw new DomainException(
          ErrorCode.RESOURCE_TYPE_IN_USE,
          'Системный тип «Переговорные» нельзя перенести в архив',
        );
      }
      if (await this.repo.hasActiveResources(id, tx)) {
        throw new DomainException(
          ErrorCode.RESOURCE_TYPE_IN_USE,
          'Нельзя архивировать тип, пока в нём есть активные ресурсы',
        );
      }
      if (
        typeof this.repo.hasActiveReferencingTypes === 'function' &&
        (await this.repo.hasActiveReferencingTypes(id, tx))
      ) {
        throw new DomainException(
          ErrorCode.RESOURCE_TYPE_IN_USE,
          'Нельзя архивировать тип: на него ссылаются другие активные типы ресурсов',
        );
      }
      const row = await this.repo.update(id, { archivedAt: new Date() }, tx);
      await this.events.emit(
        tx,
        RESOURCE_EVENTS.TYPE_CHANGED,
        {
          typeId: id,
          change: 'archived',
          ...(existing.requiresApproval ? { affectsApproval: true } : {}),
        },
        { actorId: user.id, aggregateType: 'resource_type', aggregateId: id },
      );
      return row;
    });
    return this.toDto(updated, 0, actor);
  }

  /** Восстановление типа ресурса из архива (перехватывает коллизию активного имени). */
  async restore(user: AuthUser, id: string): Promise<ResourceType> {
    const actor = await this.access.resolveActor(user);
    const updated = await this.txRunner.run(async (tx) => {
      await lockResourceTypesTx(this.repo, tx, [id], true);
      const existing = await this.repo.findById(id, tx);
      if (!existing) throw new DomainException(ErrorCode.NOT_FOUND, 'Тип ресурса не найден');
      let row: PrismaResourceType;
      try {
        row = await this.repo.update(id, { archivedAt: null }, tx);
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw new DomainException(
            ErrorCode.RESOURCE_TYPE_NAME_TAKEN,
            'Тип с таким именем уже существует',
          );
        }
        throw err;
      }
      await this.events.emit(
        tx,
        RESOURCE_EVENTS.TYPE_CHANGED,
        {
          typeId: id,
          change: 'restored',
          ...(existing.requiresApproval ? { affectsApproval: true } : {}),
        },
        { actorId: user.id, aggregateType: 'resource_type', aggregateId: id },
      );
      return row;
    });
    return this.toDto(updated, 0, actor);
  }
}
