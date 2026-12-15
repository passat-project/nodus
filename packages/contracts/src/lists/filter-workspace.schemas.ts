import { z } from 'zod';

import { FILTER_LIMITS, filterFieldKeySchema } from './filter-query.schemas.js';
import { listEntitySchema, savedViewSchema } from './list-view.schemas.js';

/**
 * Контракты рабочего пространства фильтров, личных предпочтений (`user_filter_prefs`)
 * и корпоративных дефолтов администратора (`company_filter_defaults`, #1319).
 */

/** Ключ поверхности списка/экрана (например, `tasks.list`, `letters.incoming`, `calendar.meetings`). */
export const filterViewKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9._-]+$/);
export type FilterViewKey = z.infer<typeof filterViewKeySchema>;

/** Ссылка на закреплённый или дефолтный фильтр: серверный `SavedView` или встроенный пресет. */
export const pinRefSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('view'), viewId: z.uuid() }).strict(),
  z.object({ kind: z.literal('builtin'), builtinId: z.string().min(1).max(60) }).strict(),
]);
export type PinRef = z.infer<typeof pinRefSchema>;

/** Метаданные корпоративных настроек поверхности (`company_filter_defaults`). */
export const companyDefaultsMetaSchema = z.object({
  defaultsEpoch: z.number().int().min(1),
  fieldsEpoch: z.number().int().min(1),
  defaultPin: pinRefSchema.nullable(),
  visibleFields: z.array(filterFieldKeySchema).max(FILTER_LIMITS.maxVisibleFields).nullable(),
  updatedAt: z.iso.datetime().nullable(),
});
export type CompanyDefaultsMeta = z.infer<typeof companyDefaultsMetaSchema>;

/** Query-параметры `GET /api/v1/views/workspace`. */
export const viewsWorkspaceQuerySchema = z.object({
  viewKey: filterViewKeySchema,
  entity: listEntitySchema,
  projectId: z.uuid().optional(),
  registryId: z.uuid().optional(),
});
export type ViewsWorkspaceQuery = z.infer<typeof viewsWorkspaceQuerySchema>;

/** Ответ рабочего пространства фильтров (`GET /views/workspace`, а также ответы мутаций prefs/apply). */
export const filterWorkspaceResponseSchema = z.object({
  viewKey: filterViewKeySchema,
  entity: listEntitySchema,
  views: z.array(savedViewSchema),
  /** Эффективный закреплённый фильтр (с учётом личной скрепки, эпохи компании и системного дефолта). */
  effectivePin: pinRefSchema.nullable(),
  /** Эффективный список видимых полей панели (`null` → базовые 4–5 полей модуля). */
  effectiveVisibleFields: z
    .array(filterFieldKeySchema)
    .max(FILTER_LIMITS.maxVisibleFields)
    .nullable(),
  companyDefaultsMeta: companyDefaultsMetaSchema,
  /** Может ли текущий пользователь управлять общими фильтрами и жать «Применить для всех». */
  canManageCompanyDefaults: z.boolean(),
});
export type FilterWorkspaceResponse = z.infer<typeof filterWorkspaceResponseSchema>;

/**
 * Тело `PUT /api/v1/views/prefs/:viewKey`: выборочное обновление личных осей.
 * Строго БЕЗ `.default()` (страж `update-schemas.guard.test.ts`):
 * - `undefined` — не трогать ось;
 * - `null` — явно открепить фильтр / сбросить личный набор полей в текущей эпохе.
 */
export const updateUserFilterPrefsBodySchema = z.object({
  entity: listEntitySchema,
  projectId: z.uuid().optional(),
  registryId: z.uuid().optional(),
  pinned: pinRefSchema.nullable().optional(),
  visibleFields: z
    .array(filterFieldKeySchema)
    .max(FILTER_LIMITS.maxVisibleFields)
    .nullable()
    .optional(),
});
export type UpdateUserFilterPrefsBody = z.infer<typeof updateUserFilterPrefsBodySchema>;

/** Тело `POST /api/v1/views/company-defaults/apply` (строго для `SystemRole.ADMIN`). */
export const applyCompanyFilterDefaultsBodySchema = z
  .object({
    viewKey: filterViewKeySchema,
    entity: listEntitySchema,
    projectId: z.uuid().optional(),
    registryId: z.uuid().optional(),
    applyDefaultFilter: z.boolean(),
    defaultViewId: z.uuid().nullable().optional(),
    defaultBuiltinId: z.string().min(1).max(60).nullable().optional(),
    applyVisibleFields: z.boolean(),
    visibleFields: z
      .array(filterFieldKeySchema)
      .max(FILTER_LIMITS.maxVisibleFields)
      .nullable()
      .optional(),
  })
  .superRefine((body, ctx) => {
    if (!body.applyDefaultFilter && !body.applyVisibleFields) {
      ctx.addIssue({
        code: 'custom',
        message: 'at least one of applyDefaultFilter or applyVisibleFields must be true',
      });
    }
    if (body.defaultViewId && body.defaultBuiltinId) {
      ctx.addIssue({
        code: 'custom',
        message: 'defaultViewId and defaultBuiltinId are mutually exclusive',
      });
    }
  });
export type ApplyCompanyFilterDefaultsBody = z.infer<typeof applyCompanyFilterDefaultsBodySchema>;
