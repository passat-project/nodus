import { randomUUID } from 'node:crypto';
import { Inject, Injectable, forwardRef } from '@nestjs/common';
import {
  DEFAULT_RESOURCE_TYPE_ACCESS,
  ErrorCode,
  RESOURCE_EVENTS,
  formSlots,
  type AuthUser,
  type CreateResourceTypeBody,
  type ResourceAccessActor,
  type ResourceType,
  type UpdateResourceTypeBody,
} from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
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
import { buildResourceTypeUpdateData, mapResourceTypeToDto } from './resource-type.mapper.js';
import { ResourceTypesRepository } from './resource-types.repository.js';

/** Проверяет, является ли ошибка нарушением уникальности Prisma (`P2002`). */
function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 'P2002'
  );
}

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
    return {
      items: rows.map((row) => this.toDto(row, counts.get(row.id) ?? 0, actor)),
    };
  }

  /** Проверяет, что `linkedResourceTypeId` указывает на живой тип и не образует цикл. */
  private async assertValidLinkedType(
    currentId: string | null,
    linkedId: string | null | undefined,
    tx: TransactionClient,
  ): Promise<void> {
    if (!linkedId) return;
    if (currentId && linkedId === currentId) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Тип ресурса не может ссылаться сам на себя',
      );
    }
    const target = await this.repo.findById(linkedId, tx);
    if (!target || target.archivedAt !== null) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Связанный тип ресурса не найден или находится в архиве',
      );
    }
    // Проверяем отсутствие цикла (глубина ≤ 16).
    let cursor: string | null = target.linkedResourceTypeId;
    const visited = new Set<string>([linkedId]);
    while (cursor) {
      if (cursor === currentId || visited.has(cursor)) {
        throw new DomainException(
          ErrorCode.VALIDATION_FAILED,
          'Обнаружена циклическая связь между типами ресурсов',
        );
      }
      visited.add(cursor);
      const next = await this.repo.findById(cursor, tx);
      cursor = next?.linkedResourceTypeId ?? null;
    }
  }

  /** Создание типа ресурса (`WORKFLOW_MANAGE`). */
  async create(user: AuthUser, body: CreateResourceTypeBody): Promise<ResourceType> {
    const actor = await this.access.resolveActor(user);
    const created = await this.txRunner.run(async (tx) => {
      await this.assertValidLinkedType(null, body.linkedResourceTypeId, tx);
      const form = body.form ?? { fields: [] };
      const fieldIds = formSlots(form).map((s) => s.fieldId);
      const id = randomUUID();
      if (fieldIds.length > 0) await this.cfRegistry.lockRegistry(tx);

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
            bookableInMeeting: body.bookableInMeeting ?? false,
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
        { typeId: row.id, change: 'created' },
        { actorId: user.id, aggregateType: 'resource_type', aggregateId: row.id },
      );
      return row;
    });
    return this.toDto(created, 0, actor);
  }

  /** Обновление типа ресурса с проверкой `RESOURCE_TYPE_IN_USE` и синхронизацией формы. */
  async update(user: AuthUser, id: string, body: UpdateResourceTypeBody): Promise<ResourceType> {
    const actor = await this.access.resolveActor(user);
    const [updated, counts] = await this.txRunner.run(async (tx) => {
      const existing = await this.repo.findById(id, tx);
      if (!existing) throw new DomainException(ErrorCode.NOT_FOUND, 'Тип ресурса не найден');

      if (body.linkedResourceTypeId !== undefined) {
        await this.assertValidLinkedType(id, body.linkedResourceTypeId, tx);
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
        await this.cfRegistry.lockRegistry(tx);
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

      await this.events.emit(
        tx,
        RESOURCE_EVENTS.TYPE_CHANGED,
        { typeId: id, change: 'updated' },
        { actorId: user.id, aggregateType: 'resource_type', aggregateId: id },
      );
      const countMap = await this.repo.countActiveResourcesByType(tx);
      return [row, countMap] as const;
    });
    return this.toDto(updated, counts.get(id) ?? 0, actor);
  }

  /** Архивация типа ресурса (запрещена, если у типа есть неархивные ресурсы). */
  async archive(user: AuthUser, id: string): Promise<ResourceType> {
    const actor = await this.access.resolveActor(user);
    const updated = await this.txRunner.run(async (tx) => {
      const existing = await this.repo.findById(id, tx);
      if (!existing) throw new DomainException(ErrorCode.NOT_FOUND, 'Тип ресурса не найден');
      if (await this.repo.hasActiveResources(id, tx)) {
        throw new DomainException(
          ErrorCode.RESOURCE_TYPE_IN_USE,
          'Нельзя архивировать тип, пока в нём есть активные ресурсы',
        );
      }
      const row = await this.repo.update(id, { archivedAt: new Date() }, tx);
      await this.events.emit(
        tx,
        RESOURCE_EVENTS.TYPE_CHANGED,
        { typeId: id, change: 'archived' },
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
        { typeId: id, change: 'restored' },
        { actorId: user.id, aggregateType: 'resource_type', aggregateId: id },
      );
      return row;
    });
    return this.toDto(updated, 0, actor);
  }
}
