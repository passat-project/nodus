import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional, forwardRef } from '@nestjs/common';
import {
  DEFAULT_REGISTRY_ACCESS,
  ErrorCode,
  Permission,
  REGISTRY_EVENTS,
  REGISTRY_LIMITS,
  attributeFormSchema,
  isFieldFormSlot,
  type AttributeForm,
  type AuthUser,
  type CreateRegistryBody,
  type Registry,
  type RegistryAccessSummary,
  type UpdateRegistryBody,
} from '@nodus/contracts';
import type { Prisma } from '../../generated/prisma/client.js';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { TransactionRunner } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { EventBus } from '../../core/events/event-bus.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../custom-fields/ports/custom-field-registry.port.js';
import { RegistriesRepository, type RegistryRecord } from './registries.repository.js';
import { parseRegistryAccess, RegistryAccessService } from './registry-access.service.js';
import { maskRegistryAccessForViewer } from './registry-rows-guards.js';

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
    @Optional()
    @Inject(forwardRef(() => CUSTOM_FIELD_REGISTRY))
    private readonly cfRegistry?: CustomFieldRegistry,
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
      const viewer = this.access.viewerAccessFor(row.accessJson, accessActor, {
        appendOnly: row.appendOnly,
      });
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
    const viewer = this.access.viewerAccessFor(row.accessJson, accessActor, {
      appendOnly: row.appendOnly,
    });
    if (!viewer.canView || (row.archivedAt && !accessActor.canManage)) {
      throw new DomainException(ErrorCode.REGISTRY_NOT_FOUND, 'Registry not found', undefined, 404);
    }
    return this.toDto(row, viewer);
  }

  /** Создание нового реестра (только `workflow.manage`). */
  async create(user: AuthUser, body: CreateRegistryBody): Promise<Registry> {
    return this.txRunner.run(async (tx) => {
      if (typeof this.repo.countAll === 'function') {
        const total = await this.repo.countAll(tx);
        if (total >= REGISTRY_LIMITS.maxRegistries) {
          throw new DomainException(
            ErrorCode.CONFLICT,
            'Registry limit reached',
            { limit: REGISTRY_LIMITS.maxRegistries },
            409,
          );
        }
      }
      // У ещё не созданного реестра не может быть привязанных колонок в форме/подписи.
      const initialSlotIds = (body.form?.fields ?? [])
        .filter(isFieldFormSlot)
        .map((s) => s.fieldId);
      if (body.titleFieldId || initialSlotIds.length > 0) {
        throw new DomainException(
          ErrorCode.VALIDATION_FAILED,
          'Cannot reference unbound attributes when creating registry',
          {
            fieldIds: [
              ...new Set([...(body.titleFieldId ? [body.titleFieldId] : []), ...initialSlotIds]),
            ],
          },
          422,
        );
      }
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
          appendOnly: body.appendOnly ?? false,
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
      const viewer = this.access.viewerAccessFor(row.accessJson, accessActor, {
        appendOnly: row.appendOnly,
      });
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
      await this.assertBoundFields(id, body.titleFieldId, body.form, tx);
      const patch: Parameters<RegistriesRepository['update']>[1] = {};
      if (body.name !== undefined) patch.name = body.name;
      if (body.description !== undefined) patch.description = body.description;
      if (body.icon !== undefined) patch.icon = body.icon;
      if (body.color !== undefined) patch.color = body.color;
      if (body.access !== undefined) patch.accessJson = body.access as Prisma.InputJsonValue;
      if (body.form !== undefined) patch.formJson = body.form as Prisma.InputJsonValue;
      if (body.titleFieldId !== undefined) patch.titleFieldId = body.titleFieldId;
      if (body.appendOnly !== undefined) patch.appendOnly = body.appendOnly;
      // Фиксируем ручную правку настроек реестра, чтобы повторный посев её не затёр (ADR-0021).
      if (Object.keys(patch).length > 0) patch.customizedAt = new Date();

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
      const viewer = this.access.viewerAccessFor(updated.accessJson, accessActor, {
        appendOnly: updated.appendOnly,
      });
      return this.toDto(updated, viewer);
    });
  }

  /** Проверяет, что `titleFieldId` и все поля формы принадлежат атрибутам этого реестра (#636). */
  private async assertBoundFields(
    registryId: string,
    titleFieldId: string | null | undefined,
    form: AttributeForm | undefined,
    tx: TransactionClient,
  ): Promise<void> {
    if (!this.cfRegistry) return;
    const slotIds = (form?.fields ?? []).filter(isFieldFormSlot).map((s) => s.fieldId);
    const wanted = [...new Set([...(titleFieldId ? [titleFieldId] : []), ...slotIds])];
    if (wanted.length === 0) return;
    const defs = await this.cfRegistry.definitions(
      { target: { kind: 'registry_kind', id: registryId } },
      tx,
    );
    const bound = new Set(defs.map((d) => d.id));
    const unbound = wanted.filter((fid) => !bound.has(fid));
    if (unbound.length > 0) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Form or title references attributes not bound to this registry',
        { fieldIds: unbound },
        422,
      );
    }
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
      const viewer = this.access.viewerAccessFor(updated.accessJson, accessActor, {
        appendOnly: updated.appendOnly,
      });
      return this.toDto(updated, viewer);
    });
  }

  private toDto(row: RegistryRecord, viewer: Registry['viewer']): Registry {
    const access = maskRegistryAccessForViewer(
      parseRegistryAccess(row.accessJson),
      viewer.canManage,
    );
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      icon: row.icon,
      color: row.color,
      access,
      form: parseRegistryForm(row.formJson),
      titleFieldId: row.titleFieldId,
      appendOnly: row.appendOnly,
      archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      viewer,
    };
  }
}
