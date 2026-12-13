import type {
  ResourceAccessActor,
  ResourceType,
  ResourceTypeViewerAccess,
  UpdateResourceTypeBody,
} from '@nodus/contracts';

import type {
  Prisma,
  ResourceType as PrismaResourceType,
} from '../../../generated/prisma/client.js';
import { parseResourceTypeAccess, parseResourceTypeForm } from '../calendar-access.service.js';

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
    bookableInMeeting: row.bookableInMeeting,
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
    ...(body.bookableInMeeting !== undefined ? { bookableInMeeting: body.bookableInMeeting } : {}),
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

/** Реэкспорт типа контекста актёра для удобства сервисов типов ресурсов. */
export type { ResourceAccessActor };
