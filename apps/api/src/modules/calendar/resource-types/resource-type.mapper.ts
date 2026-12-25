import {
  ErrorCode,
  formSlots,
  type AttributeForm,
  type ResourceAccessActor,
  type ResourceType,
  type ResourceTypeViewerAccess,
  type UpdateResourceTypeBody,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type {
  Prisma,
  ResourceType as PrismaResourceType,
} from '../../../generated/prisma/client.js';
import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import { parseResourceTypeAccess, parseResourceTypeForm } from '../calendar-access.service.js';
import type { ResourceTypesRepository } from './resource-types.repository.js';

/** Преобразует запись Prisma в контрактный DTO `ResourceType`. */
export function mapResourceTypeToDto(
  row: PrismaResourceType,
  resourcesCount: number,
  viewer: ResourceTypeViewerAccess,
): ResourceType {
  return {
    id: row.id,
    code: row.code,
    customizedAt: row.customizedAt ? row.customizedAt.toISOString() : null,
    catalogRevision: row.catalogRevision,
    name: row.name,
    icon: row.icon,
    color: row.color,
    defaultScale: row.defaultScale as ResourceType['defaultScale'],
    allowOpenEnded: row.allowOpenEnded,
    allowQuantityPool: row.allowQuantityPool,
    requiresApproval: row.requiresApproval,
    linkedResourceTypeId: row.linkedResourceTypeId,
    linkedResourceOptional: row.linkedResourceOptional,
    form: parseResourceTypeForm(row.formJson),
    access: parseResourceTypeAccess(row.accessJson),
    sortOrder: row.sortOrder,
    archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    resourcesCount,
    viewer,
  };
}

/** Собирает Prisma-патч обновления типа ресурса с фиксацией `customizedAt` (ADR-0021). */
export function buildResourceTypeUpdateData(
  body: UpdateResourceTypeBody,
  existingCustomizedAt: Date | null,
): Prisma.ResourceTypeUncheckedUpdateInput {
  return {
    ...(body.name !== undefined ? { name: body.name.trim() } : {}),
    ...(body.icon !== undefined ? { icon: body.icon } : {}),
    ...(body.color !== undefined ? { color: body.color } : {}),
    ...(body.defaultScale !== undefined ? { defaultScale: body.defaultScale } : {}),
    ...(body.allowOpenEnded !== undefined ? { allowOpenEnded: body.allowOpenEnded } : {}),
    ...(body.allowQuantityPool !== undefined ? { allowQuantityPool: body.allowQuantityPool } : {}),
    ...(body.requiresApproval !== undefined ? { requiresApproval: body.requiresApproval } : {}),
    ...(body.linkedResourceTypeId !== undefined
      ? { linkedResourceTypeId: body.linkedResourceTypeId }
      : {}),
    ...(body.linkedResourceOptional !== undefined
      ? { linkedResourceOptional: body.linkedResourceOptional }
      : {}),
    ...(body.form !== undefined ? { formJson: body.form as unknown as Prisma.InputJsonValue } : {}),
    ...(body.access !== undefined
      ? { accessJson: body.access as unknown as Prisma.InputJsonValue }
      : {}),
    ...(body.sortOrder !== undefined ? { sortOrder: body.sortOrder } : {}),
    customizedAt: existingCustomizedAt ?? new Date(),
  };
}

/** Проверяет, является ли ошибка нарушением уникальности Prisma (`P2002`). */
export function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 'P2002'
  );
}

/**
 * Проверяет состав слотов формы типа ресурса под уже взятым `lockRegistry(tx)` (#470):
 * - запрещает несуществующие в реестре `fieldId`;
 * - запрещает глобальные переменные компании (`isCompany`) и счётчики (`counter`);
 * - запрещает формульные слоты (`formula != null`).
 */
export async function assertValidResourceTypeForm(
  form: AttributeForm,
  cfRegistry: CustomFieldRegistry,
  tx: TransactionClient,
): Promise<void> {
  const slots = formSlots(form);
  if (slots.length === 0) return;
  for (const slot of slots) {
    if ('formula' in slot && (slot as { formula?: unknown }).formula != null) {
      throw new DomainException(
        ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
        'Формулы не поддерживаются в форме бронирования ресурса',
        { fieldId: slot.fieldId },
      );
    }
  }
  const defs = await cfRegistry.definitions({}, tx);
  const defMap = new Map(defs.map((d) => [d.id, d]));
  const invalidIds: string[] = [];
  for (const slot of slots) {
    const def = defMap.get(slot.fieldId);
    if (!def || def.isCompany || def.type === 'counter') {
      invalidIds.push(slot.fieldId);
    }
  }
  if (invalidIds.length > 0) {
    throw new DomainException(
      ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
      'Форма типа ресурса содержит недопустимый или отсутствующий атрибут',
      { fieldIds: invalidIds },
    );
  }
}

/** Проверяет, что `linkedResourceTypeId` указывает на живой тип и не образует цикл (глубина ≤ 16). */
export async function assertValidLinkedResourceType(
  repo: ResourceTypesRepository,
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
  const target = await repo.findById(linkedId, tx);
  if (!target || target.archivedAt !== null) {
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      'Связанный тип ресурса не найден или находится в архиве',
    );
  }
  let cursor: string | null = target.linkedResourceTypeId;
  const visited = new Set<string>([linkedId]);
  while (cursor) {
    if (cursor === currentId || visited.has(cursor) || visited.size >= 16) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Обнаружена циклическая или слишком глубокая связь между типами ресурсов',
      );
    }
    visited.add(cursor);
    const next = await repo.findById(cursor, tx);
    cursor = next?.linkedResourceTypeId ?? null;
  }
}

/** Захватывает advisory-лок графа связей и `resource_types FOR UPDATE` в каноническом порядке. */
export async function lockResourceTypesTx(
  repo: ResourceTypesRepository,
  tx: TransactionClient,
  ids: readonly string[],
  lockGraph: boolean,
): Promise<void> {
  if (lockGraph && typeof repo.lockGraphAdvisory === 'function') {
    await repo.lockGraphAdvisory(tx);
  }
  if (ids.length > 0 && typeof repo.lockByIdsForUpdate === 'function') {
    await repo.lockByIdsForUpdate(ids, tx);
  }
}

/** Реэкспорт типа контекста актёра для удобства сервисов типов ресурсов. */
export type { ResourceAccessActor };
