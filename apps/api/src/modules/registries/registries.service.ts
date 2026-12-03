import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  DEFAULT_REGISTRY_ACCESS,
  ErrorCode,
  Permission,
  REGISTRY_EVENTS,
  attributeFormSchema,
  type AttributeForm,
  type AuthUser,
  type CreateRegistryBody,
  type Registry,
  type RegistryAccessSummary,
  type UpdateRegistryBody,
} from '@nodus/contracts';
import type { Prisma } from '../../generated/prisma/client.js';

import { TransactionRunner } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { EventBus } from '../../core/events/event-bus.js';
import { RegistriesRepository, type RegistryRecord } from './registries.repository.js';
import { parseRegistryAccess, RegistryAccessService } from './registry-access.service.js';

const EMPTY_FORM: AttributeForm = { fields: [] };

/** Разбор формы строки из JSONB с откатом на пустую форму. */
export function parseRegistryForm(raw: unknown): AttributeForm {
  const parsed = attributeFormSchema.safeParse(raw);
  return parsed.success ? parsed.data : EMPTY_FORM;
}

/**
 * Сервис управления реестрами (#636): список доступных реестров,
 * сводка доступа к вкладке «Автоматизация → Реестры», CRUD и архивация.
 */
@Injectable()
export class RegistriesService {
  constructor(
    private readonly repo: RegistriesRepository,
    private readonly access: RegistryAccessService,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
  ) {}

  /** Сводка видимости вкладки «Автоматизация → Реестры» для текущего пользователя. */
  async accessSummary(user: AuthUser): Promise<RegistryAccessSummary> {
    const canManage = user.permissions.includes(Permission.WORKFLOW_MANAGE);
    if (canManage) return { hasAnyAccess: true, canManage: true };
    const accessActor = await this.access.resolveActor(user);
    const rows = await this.repo.findAll({ includeArchived: false });
    const hasAnyAccess = rows.some(
      (row) => this.access.viewerAccessFor(row.accessJson, accessActor).canView,
    );
    return { hasAnyAccess, canManage: false };
  }

  /** Список реестров, доступных текущему пользователю (`includeArchived` только для настройщика). */
  async list(user: AuthUser, opts: { includeArchived?: boolean } = {}): Promise<Registry[]> {
    const accessActor = await this.access.resolveActor(user);
    const includeArchived = Boolean(opts.includeArchived && accessActor.canManage);
    const rows = await this.repo.findAll({ includeArchived });
    const result: Registry[] = [];
    for (const row of rows) {
      const viewer = this.access.viewerAccessFor(row.accessJson, accessActor);
      if (viewer.canView) {
        result.push(this.toDto(row, viewer));
      }
    }
    return result;
  }

  /** Получение карточки реестра по UUID; без права `view` — 404 без оракула. */
  async getById(user: AuthUser, id: string): Promise<Registry> {
    const row = await this.repo.findById(id);
    if (!row) {
      throw new DomainException(ErrorCode.REGISTRY_NOT_FOUND, 'Registry not found', undefined, 404);
    }
    const accessActor = await this.access.resolveActor(user);
    const viewer = this.access.viewerAccessFor(row.accessJson, accessActor);
    if (!viewer.canView || (row.archivedAt && !accessActor.canManage)) {
      throw new DomainException(ErrorCode.REGISTRY_NOT_FOUND, 'Registry not found', undefined, 404);
    }
    return this.toDto(row, viewer);
  }

  /** Создание нового реестра (только `workflow.manage`). */
  async create(user: AuthUser, body: CreateRegistryBody): Promise<Registry> {
    return this.txRunner.run(async (tx) => {
      const existing = await this.repo.findActiveByName(body.name, undefined, tx);
      if (existing) {
        throw new DomainException(
          ErrorCode.REGISTRY_NAME_TAKEN,
          'Registry name already taken',
          { registryId: existing.id },
          409,
        );
      }
      const id = randomUUID();
      const row = await this.repo.create(
        {
          id,
          name: body.name,
          description: body.description ?? null,
          icon: body.icon ?? null,
          color: body.color ?? null,
          accessJson: (body.access ?? DEFAULT_REGISTRY_ACCESS) as Prisma.InputJsonValue,
          formJson: (body.form ?? EMPTY_FORM) as Prisma.InputJsonValue,
          titleFieldId: body.titleFieldId ?? null,
          createdBy: user.id,
        },
        tx,
      );
      await this.eventBus.emit(
        tx,
        REGISTRY_EVENTS.CREATED,
        { registryId: row.id },
        {
          actorId: user.id,
          aggregateType: 'registry',
          aggregateId: row.id,
        },
      );
      const accessActor = await this.access.resolveActor(user, tx);
      const viewer = this.access.viewerAccessFor(row.accessJson, accessActor);
      return this.toDto(row, viewer);
    });
  }

  /** Обновление настроек реестра (имя, описание, права, форма, колонка подписи). */
  async update(user: AuthUser, id: string, body: UpdateRegistryBody): Promise<Registry> {
    return this.txRunner.run(async (tx) => {
      const current = await this.repo.findById(id, tx);
      if (!current) {
        throw new DomainException(
          ErrorCode.REGISTRY_NOT_FOUND,
          'Registry not found',
          undefined,
          404,
        );
      }
      if (body.name !== undefined && body.name.toLowerCase() !== current.name.toLowerCase()) {
        const taken = await this.repo.findActiveByName(body.name, id, tx);
        if (taken) {
          throw new DomainException(
            ErrorCode.REGISTRY_NAME_TAKEN,
            'Registry name already taken',
            { registryId: taken.id },
            409,
          );
        }
      }
      const patch: Parameters<RegistriesRepository['update']>[1] = {};
      if (body.name !== undefined) patch.name = body.name;
      if (body.description !== undefined) patch.description = body.description;
      if (body.icon !== undefined) patch.icon = body.icon;
      if (body.color !== undefined) patch.color = body.color;
      if (body.access !== undefined) patch.accessJson = body.access as Prisma.InputJsonValue;
      if (body.form !== undefined) patch.formJson = body.form as Prisma.InputJsonValue;
      if (body.titleFieldId !== undefined) patch.titleFieldId = body.titleFieldId;

      const updated = await this.repo.update(id, patch, tx);
      await this.eventBus.emit(
        tx,
        REGISTRY_EVENTS.UPDATED,
        { registryId: updated.id, fields: Object.keys(patch) },
        {
          actorId: user.id,
          aggregateType: 'registry',
          aggregateId: updated.id,
        },
      );
      const accessActor = await this.access.resolveActor(user, tx);
      const viewer = this.access.viewerAccessFor(updated.accessJson, accessActor);
      return this.toDto(updated, viewer);
    });
  }

  /** Архивация реестра (мягкое отключение: существующие строки остаются читаемыми настройщику). */
  async archive(user: AuthUser, id: string): Promise<Registry> {
    return this.setArchived(user, id, new Date());
  }

  /** Восстановление реестра из архива (с проверкой уникальности имени). */
  async restore(user: AuthUser, id: string): Promise<Registry> {
    return this.setArchived(user, id, null);
  }

  private async setArchived(
    user: AuthUser,
    id: string,
    archivedAt: Date | null,
  ): Promise<Registry> {
    return this.txRunner.run(async (tx) => {
      const current = await this.repo.findById(id, tx);
      if (!current) {
        throw new DomainException(
          ErrorCode.REGISTRY_NOT_FOUND,
          'Registry not found',
          undefined,
          404,
        );
      }
      if (archivedAt === null) {
        const taken = await this.repo.findActiveByName(current.name, id, tx);
        if (taken) {
          throw new DomainException(
            ErrorCode.REGISTRY_NAME_TAKEN,
            'Registry name already taken',
            { registryId: taken.id },
            409,
          );
        }
      }
      const updated = await this.repo.update(id, { archivedAt }, tx);
      await this.eventBus.emit(
        tx,
        archivedAt === null ? REGISTRY_EVENTS.UPDATED : REGISTRY_EVENTS.ARCHIVED,
        archivedAt === null
          ? { registryId: updated.id, fields: ['archivedAt'] }
          : { registryId: updated.id },
        {
          actorId: user.id,
          aggregateType: 'registry',
          aggregateId: updated.id,
        },
      );
      const accessActor = await this.access.resolveActor(user, tx);
      const viewer = this.access.viewerAccessFor(updated.accessJson, accessActor);
      return this.toDto(updated, viewer);
    });
  }

  private toDto(row: RegistryRecord, viewer: Registry['viewer']): Registry {
    const parsedAccess = parseRegistryAccess(row.accessJson);
    // Обычным зрителям без `canManage` скрываем внутренние списки субъектов доступа.
    const access = viewer.canManage
      ? parsedAccess
      : {
          view: { mode: parsedAccess.view.mode, roleIds: [], departmentIds: [], userIds: [] },
          create: { mode: parsedAccess.create.mode, roleIds: [], departmentIds: [], userIds: [] },
          edit: { mode: parsedAccess.edit.mode, roleIds: [], departmentIds: [], userIds: [] },
          delete: { mode: parsedAccess.delete.mode, roleIds: [], departmentIds: [], userIds: [] },
        };
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      icon: row.icon,
      color: row.color,
      access,
      form: parseRegistryForm(row.formJson),
      titleFieldId: row.titleFieldId,
      archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      viewer,
    };
  }
}
