import { z } from 'zod';

import { attributeFormSchema } from '../forms/attribute-form.js';
import { resourceTypeAccessSchema, resourceTypeViewerAccessSchema } from './resource-access.js';

/** Лимиты справочника типов ресурсов (#470, Р2). */
export const RESOURCE_TYPE_LIMITS = {
  nameMax: 100,
  iconMax: 40,
  colorMax: 24,
  maxTypes: 100,
} as const;

/** Масштаб по умолчанию для типа ресурса на диаграмме Ганта. */
export const resourceTypeDefaultScaleSchema = z.enum(['day', 'week', 'month']);
export type ResourceTypeDefaultScale = z.infer<typeof resourceTypeDefaultScaleSchema>;

/** Короткая ссылка на тип ресурса (для селекторов и привязок `custom-fields`). */
export const resourceTypeRefSchema = z
  .object({
    id: z.uuid(),
    name: z.string().min(1),
    icon: z.string().min(1),
    color: z.string().min(1),
    archivedAt: z.iso.datetime().nullable(),
  })
  .strict();
export type ResourceTypeRef = z.infer<typeof resourceTypeRefSchema>;

/** Полный DTO типа ресурса (вкладка «Автоматизация → Ресурсы» и каталог Ганта). */
export const resourceTypeSchema = z
  .object({
    id: z.uuid(),
    code: z.string().min(1).nullable(),
    customizedAt: z.iso.datetime().nullable(),
    catalogRevision: z.number().int().min(1),
    name: z.string().min(1).max(RESOURCE_TYPE_LIMITS.nameMax),
    icon: z.string().min(1).max(RESOURCE_TYPE_LIMITS.iconMax),
    color: z.string().min(1).max(RESOURCE_TYPE_LIMITS.colorMax),
    defaultScale: resourceTypeDefaultScaleSchema,
    allowOpenEnded: z.boolean(),
    allowQuantityPool: z.boolean(),
    bookableInMeeting: z.boolean(),
    requiresApproval: z.boolean(),
    linkedResourceTypeId: z.uuid().nullable(),
    linkedResourceOptional: z.boolean(),
    form: attributeFormSchema,
    access: resourceTypeAccessSchema,
    sortOrder: z.number().int().min(0),
    archivedAt: z.iso.datetime().nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    /** Число живых (неархивных) ресурсов данного типа. */
    resourcesCount: z.number().int().min(0),
    /** Вычисленные права текущего пользователя на этот тип. */
    viewer: resourceTypeViewerAccessSchema,
  })
  .strict();
export type ResourceType = z.infer<typeof resourceTypeSchema>;

/** Параметры запроса `GET /resources/types`. */
export const listResourceTypesQuerySchema = z.object({
  includeArchived: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .transform((v) => v === true || v === 'true')
    .optional(),
});
export type ListResourceTypesQuery = z.infer<typeof listResourceTypesQuerySchema>;

/** Ответ списка типов ресурсов (`GET /resources/types`). */
export const listResourceTypesResponseSchema = z
  .object({
    items: z.array(resourceTypeSchema),
  })
  .strict();
export type ListResourceTypesResponse = z.infer<typeof listResourceTypesResponseSchema>;

/** Тело создания типа ресурса (`POST /resources/types`). */
export const createResourceTypeBodySchema = z
  .object({
    name: z.string().trim().min(1).max(RESOURCE_TYPE_LIMITS.nameMax),
    icon: z.string().trim().min(1).max(RESOURCE_TYPE_LIMITS.iconMax).optional(),
    color: z.string().trim().min(1).max(RESOURCE_TYPE_LIMITS.colorMax).optional(),
    defaultScale: resourceTypeDefaultScaleSchema.optional(),
    allowOpenEnded: z.boolean().optional(),
    allowQuantityPool: z.boolean().optional(),
    bookableInMeeting: z.boolean().optional(),
    requiresApproval: z.boolean().optional(),
    linkedResourceTypeId: z.uuid().nullable().optional(),
    linkedResourceOptional: z.boolean().optional(),
    form: attributeFormSchema.optional(),
    access: resourceTypeAccessSchema.optional(),
    sortOrder: z.number().int().min(0).optional(),
  })
  .strict();
export type CreateResourceTypeBody = z.infer<typeof createResourceTypeBodySchema>;

/** Тело обновления типа ресурса (`PATCH /resources/types/:id`, без `.default()`). */
export const updateResourceTypeBodySchema = z
  .object({
    name: z.string().trim().min(1).max(RESOURCE_TYPE_LIMITS.nameMax).optional(),
    icon: z.string().trim().min(1).max(RESOURCE_TYPE_LIMITS.iconMax).optional(),
    color: z.string().trim().min(1).max(RESOURCE_TYPE_LIMITS.colorMax).optional(),
    defaultScale: resourceTypeDefaultScaleSchema.optional(),
    allowOpenEnded: z.boolean().optional(),
    allowQuantityPool: z.boolean().optional(),
    bookableInMeeting: z.boolean().optional(),
    requiresApproval: z.boolean().optional(),
    linkedResourceTypeId: z.uuid().nullable().optional(),
    linkedResourceOptional: z.boolean().optional(),
    form: attributeFormSchema.optional(),
    access: resourceTypeAccessSchema.optional(),
    sortOrder: z.number().int().min(0).optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'empty update' });
export type UpdateResourceTypeBody = z.infer<typeof updateResourceTypeBodySchema>;
