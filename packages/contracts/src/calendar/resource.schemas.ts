import { z } from 'zod';

import { userRefSchema } from '../directory/user-ref.schema.js';

/** Лимиты паспорта ресурса (#470, Р2). */
export const RESOURCE_LIMITS = {
  nameMax: 120,
  subtitleMax: 160,
  descriptionMax: 2000,
  statusReasonMax: 300,
  minQuantity: 1,
  maxQuantity: 50,
  maxResources: 500,
} as const;

/** Статус конкретного ресурса компании. */
export const resourceStatusSchema = z.enum(['available', 'maintenance', 'archived']);
export type ResourceStatus = z.infer<typeof resourceStatusSchema>;

/** Полный DTO ресурса компании (строка Ганта и паспорт ресурса). */
export const resourceSchema = z
  .object({
    id: z.uuid(),
    typeId: z.uuid(),
    name: z.string().min(1).max(RESOURCE_LIMITS.nameMax),
    subtitle: z.string().max(RESOURCE_LIMITS.subtitleMax).nullable(),
    description: z.string().max(RESOURCE_LIMITS.descriptionMax).nullable(),
    color: z.string().max(24).nullable(),
    quantity: z.number().int().min(RESOURCE_LIMITS.minQuantity).max(RESOURCE_LIMITS.maxQuantity),
    ownerUserId: z.uuid().nullable(),
    owner: userRefSchema.nullable(),
    status: resourceStatusSchema,
    statusReason: z.string().max(RESOURCE_LIMITS.statusReasonMax).nullable(),
    unavailableUntil: z.iso.datetime().nullable(),
    archivedAt: z.iso.datetime().nullable(),
    sortOrder: z.number().int().min(0),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    /** Сколько активных броней сейчас пересекают текущий момент времени. */
    activeBookingsCount: z.number().int().min(0),
    /** Сколько единиц ресурса свободно прямо сейчас (`max(0, quantity - activeBookingsCount)`). */
    availableNow: z.number().int().min(0),
    /** Может ли текущий пользователь редактировать/архивировать этот ресурс. */
    canManage: z.boolean(),
  })
  .strict();
export type Resource = z.infer<typeof resourceSchema>;

/** Параметры запроса `GET /resources`. */
export const listResourcesQuerySchema = z.object({
  typeId: z.uuid().optional(),
  status: resourceStatusSchema.optional(),
  ownerUserId: z.uuid().optional(),
  includeArchived: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .transform((v) => v === true || v === 'true')
    .optional(),
});
export type ListResourcesQuery = z.infer<typeof listResourcesQuerySchema>;

/** Ответ списка ресурсов (`GET /resources`). */
export const listResourcesResponseSchema = z
  .object({
    items: z.array(resourceSchema),
  })
  .strict();
export type ListResourcesResponse = z.infer<typeof listResourcesResponseSchema>;

/** Тело создания ресурса (`POST /resources`). */
export const createResourceBodySchema = z
  .object({
    typeId: z.uuid(),
    name: z.string().trim().min(1).max(RESOURCE_LIMITS.nameMax),
    subtitle: z.string().trim().max(RESOURCE_LIMITS.subtitleMax).nullable().optional(),
    description: z.string().trim().max(RESOURCE_LIMITS.descriptionMax).nullable().optional(),
    color: z.string().trim().min(1).max(24).nullable().optional(),
    quantity: z
      .number()
      .int()
      .min(RESOURCE_LIMITS.minQuantity)
      .max(RESOURCE_LIMITS.maxQuantity)
      .optional(),
    ownerUserId: z.uuid().nullable().optional(),
    status: z.enum(['available', 'maintenance']).optional(),
    statusReason: z.string().trim().max(RESOURCE_LIMITS.statusReasonMax).nullable().optional(),
    unavailableUntil: z.iso.datetime().nullable().optional(),
    sortOrder: z.number().int().min(0).max(2_147_483_647).optional(),
  })
  .strict();
export type CreateResourceBody = z.infer<typeof createResourceBodySchema>;

/** Тело редактирования ресурса (`PATCH /resources/:id`; смена `typeId` запрещена). */
export const updateResourceBodySchema = z
  .object({
    name: z.string().trim().min(1).max(RESOURCE_LIMITS.nameMax).optional(),
    subtitle: z.string().trim().max(RESOURCE_LIMITS.subtitleMax).nullable().optional(),
    description: z.string().trim().max(RESOURCE_LIMITS.descriptionMax).nullable().optional(),
    color: z.string().trim().min(1).max(24).nullable().optional(),
    quantity: z
      .number()
      .int()
      .min(RESOURCE_LIMITS.minQuantity)
      .max(RESOURCE_LIMITS.maxQuantity)
      .optional(),
    ownerUserId: z.uuid().nullable().optional(),
    status: z.enum(['available', 'maintenance']).optional(),
    statusReason: z.string().trim().max(RESOURCE_LIMITS.statusReasonMax).nullable().optional(),
    unavailableUntil: z.iso.datetime().nullable().optional(),
    sortOrder: z.number().int().min(0).max(2_147_483_647).optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'empty update' });
export type UpdateResourceBody = z.infer<typeof updateResourceBodySchema>;

/** Тело архивации ресурса (`POST /resources/:id/archive`). */
export const archiveResourceBodySchema = z
  .object({
    cancelFutureBookings: z.boolean().optional(),
  })
  .strict();
export type ArchiveResourceBody = z.infer<typeof archiveResourceBodySchema>;
