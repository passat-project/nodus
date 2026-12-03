import { z } from 'zod';

import { attributeFormSchema } from '../forms/attribute-form.js';
import { customFieldValueSchema } from '../custom-fields/custom-field-values.js';
import { customFieldRefSchema } from '../custom-fields/custom-field-refs.js';
import { customFieldFormulasSchema } from '../custom-fields/formula-api.schemas.js';
import { listQueryExtParamsSchema } from '../lists/list-view.schemas.js';
import { userRefSchema } from '../directory/user-ref.schema.js';

const customFieldValuesMapSchema = z.record(z.uuid(), customFieldValueSchema);
const customFieldValuesPatchMapSchema = z.record(z.uuid(), customFieldValueSchema.nullable());
const customFieldRefsListSchema = z.array(customFieldRefSchema);

/**
 * Контракты реестров (#636, ADR-0037 п.9, ADR-0042 п.8–10):
 * операционные журналы и справочные таблицы со своими строками.
 * Колонки — портальные атрибуты (`field_bindings.target_kind = 'registry_kind'`),
 * форма строки — единый конструктор форм (`attributeFormSchema`),
 * таблица/фильтры/группировка/итоги/CSV — общий механизм списков (#435).
 */

/** Лимиты реестров и строк. */
export const REGISTRY_LIMITS = {
  nameMax: 120,
  descriptionMax: 500,
  voidReasonMax: 500,
  maxRegistries: 200,
  maxAccessTargets: 200,
  pageLimit: 100,
  defaultLimit: 50,
  lookupLimit: 50,
} as const;

/** Правило доступа к операции реестра: все сотрудники либо выбранные роли/отделы/люди. */
export const registryAccessRuleSchema = z
  .object({
    mode: z.enum(['all', 'restricted']),
    roleIds: z.array(z.uuid()).max(REGISTRY_LIMITS.maxAccessTargets).default([]),
    departmentIds: z.array(z.uuid()).max(REGISTRY_LIMITS.maxAccessTargets).default([]),
    userIds: z.array(z.uuid()).max(REGISTRY_LIMITS.maxAccessTargets).default([]),
  })
  .strict();
export type RegistryAccessRule = z.infer<typeof registryAccessRuleSchema>;

/** Матрица прав конкретного реестра (#636): видимость, добавление, правка, аннулирование. */
export const registryAccessSchema = z
  .object({
    view: registryAccessRuleSchema,
    create: registryAccessRuleSchema,
    edit: registryAccessRuleSchema,
    void: registryAccessRuleSchema,
  })
  .strict();
export type RegistryAccess = z.infer<typeof registryAccessSchema>;

/** Дефолтное закрытое правило доступа (никому, кроме настройщика). */
export const EMPTY_REGISTRY_ACCESS_RULE: RegistryAccessRule = {
  mode: 'restricted',
  roleIds: [],
  departmentIds: [],
  userIds: [],
};

/** Дефолтная матрица прав нового реестра: видят все, добавляют/правят/аннулируют по настройке. */
export const DEFAULT_REGISTRY_ACCESS: RegistryAccess = {
  view: { mode: 'all', roleIds: [], departmentIds: [], userIds: [] },
  create: EMPTY_REGISTRY_ACCESS_RULE,
  edit: EMPTY_REGISTRY_ACCESS_RULE,
  void: EMPTY_REGISTRY_ACCESS_RULE,
};

/** Вычисленные права текущего пользователя на реестр. */
export const registryViewerAccessSchema = z
  .object({
    canView: z.boolean(),
    canCreate: z.boolean(),
    canEdit: z.boolean(),
    canVoid: z.boolean(),
    canManage: z.boolean(),
  })
  .strict();
export type RegistryViewerAccess = z.infer<typeof registryViewerAccessSchema>;

/** DTO реестра (список и карточка настройки). */
export const registrySchema = z
  .object({
    id: z.uuid(),
    name: z.string().min(1).max(REGISTRY_LIMITS.nameMax),
    description: z.string().max(REGISTRY_LIMITS.descriptionMax).nullable(),
    icon: z.string().min(1).max(40).nullable(),
    color: z.string().min(1).max(32).nullable(),
    /** Режим «только добавление»: строки не правятся и не удаляются — только аннулируются с причиной. */
    appendOnly: z.boolean(),
    access: registryAccessSchema,
    /** Форма создания/правки строки (единый конструктор форм #496). */
    form: attributeFormSchema,
    /** Атрибут-заголовок для подписи строки в ссылках и пикерах (опционально). */
    titleFieldId: z.uuid().nullable(),
    archivedAt: z.iso.datetime().nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    viewer: registryViewerAccessSchema,
  })
  .strict();
export type Registry = z.infer<typeof registrySchema>;

/** Короткая ссылка на реестр (для селекторов, пикеров и списков). */
export const registryRefSchema = z
  .object({
    id: z.uuid(),
    name: z.string().min(1),
    icon: z.string().nullable(),
    color: z.string().nullable(),
    appendOnly: z.boolean(),
    archivedAt: z.iso.datetime().nullable(),
  })
  .strict();
export type RegistryRef = z.infer<typeof registryRefSchema>;

/** Создание реестра (`POST /registries`). */
export const createRegistryBodySchema = z
  .object({
    name: z.string().trim().min(1).max(REGISTRY_LIMITS.nameMax),
    description: z.string().trim().max(REGISTRY_LIMITS.descriptionMax).nullable().optional(),
    icon: z.string().trim().min(1).max(40).nullable().optional(),
    color: z.string().trim().min(1).max(32).nullable().optional(),
    appendOnly: z.boolean().default(false),
    access: registryAccessSchema.optional(),
    form: attributeFormSchema.optional(),
    titleFieldId: z.uuid().nullable().optional(),
  })
  .strict();
export type CreateRegistryBody = z.infer<typeof createRegistryBodySchema>;

/** Обновление настроек реестра (`PATCH /registries/:id`, без `.default()`). */
export const updateRegistryBodySchema = z
  .object({
    name: z.string().trim().min(1).max(REGISTRY_LIMITS.nameMax).optional(),
    description: z.string().trim().max(REGISTRY_LIMITS.descriptionMax).nullable().optional(),
    icon: z.string().trim().min(1).max(40).nullable().optional(),
    color: z.string().trim().min(1).max(32).nullable().optional(),
    appendOnly: z.boolean().optional(),
    access: registryAccessSchema.optional(),
    form: attributeFormSchema.optional(),
    titleFieldId: z.uuid().nullable().optional(),
  })
  .strict();
export type UpdateRegistryBody = z.infer<typeof updateRegistryBodySchema>;

/** Гидрированный контекст создания строки (только доступные зрителю сущности). */
export const registryRowContextSchema = z
  .object({
    project: z.object({ id: z.uuid(), name: z.string() }).strict().nullable(),
    node: z.object({ id: z.uuid(), name: z.string() }).strict().nullable(),
    task: z
      .object({ id: z.uuid(), number: z.number().int(), title: z.string() })
      .strict()
      .nullable(),
    letter: z
      .object({ id: z.uuid(), regNumber: z.string().nullable(), subject: z.string() })
      .strict()
      .nullable(),
  })
  .strict();
export type RegistryRowContext = z.infer<typeof registryRowContextSchema>;

/** DTO строки реестра: значения колонок, живые формулы, контекст, аннулирование. */
export const registryRowSchema = z
  .object({
    id: z.uuid(),
    registryId: z.uuid(),
    projectId: z.uuid().nullable(),
    nodeId: z.uuid().nullable(),
    taskId: z.uuid().nullable(),
    letterId: z.uuid().nullable(),
    context: registryRowContextSchema,
    customFields: customFieldValuesMapSchema,
    customFieldRefs: customFieldRefsListSchema,
    customFieldFormulas: customFieldFormulasSchema.optional(),
    /** Подпись строки (номер/заголовок) для ссылок, пикеров и поиска. */
    displayTitle: z.string(),
    createdBy: userRefSchema,
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    voidedAt: z.iso.datetime().nullable(),
    voidedBy: userRefSchema.nullable(),
    voidReason: z.string().nullable(),
  })
  .strict();
export type RegistryRow = z.infer<typeof registryRowSchema>;

/** Принудительная рамка места при чтении строк реестра (вкладки карточек #637). */
export const registryRowScopeKindSchema = z.enum(['project', 'node', 'task', 'letter']);
export type RegistryRowScopeKind = z.infer<typeof registryRowScopeKindSchema>;

/** Запрос списка строк реестра (`GET /registries/:id/rows`) — единый механизм #435. */
export const listRegistryRowsQuerySchema = z
  .object({
    cursor: z.string().min(1).optional(),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(REGISTRY_LIMITS.pageLimit)
      .default(REGISTRY_LIMITS.defaultLimit),
    search: z.string().trim().max(200).optional(),
    /** Фильтр по аннулированию: all (по умолчанию — аннулированные видны с пометкой), active, voided. */
    voided: z.enum(['all', 'active', 'voided']).default('all'),
    /** Рамка карточки (#637): принудительно накладывается сервером. */
    scopeKind: registryRowScopeKindSchema.optional(),
    scopeId: z.uuid().optional(),
    filter: listQueryExtParamsSchema.shape.filter.optional(),
    sort: listQueryExtParamsSchema.shape.sort.optional(),
    group: listQueryExtParamsSchema.shape.group.optional(),
    totals: listQueryExtParamsSchema.shape.totals.optional(),
  })
  .strict()
  .refine((q) => (q.scopeKind === undefined) === (q.scopeId === undefined), {
    message: 'scopeKind and scopeId must be provided together',
  });
export type ListRegistryRowsQuery = z.infer<typeof listRegistryRowsQuerySchema>;

/** Добавление строки вручную (`POST /registries/:id/rows`). */
export const createRegistryRowBodySchema = z
  .object({
    customFields: customFieldValuesMapSchema.default({}),
    projectId: z.uuid().nullable().optional(),
    nodeId: z.uuid().nullable().optional(),
    taskId: z.uuid().nullable().optional(),
    letterId: z.uuid().nullable().optional(),
    /** Подтверждение выдачи номера при пустых частях шаблона счётчика (#630). */
    confirmEmptyNumberParts: z.boolean().optional(),
  })
  .strict();
export type CreateRegistryRowBody = z.infer<typeof createRegistryRowBodySchema>;

/** Правка строки реестра (`PATCH /registries/:id/rows/:rowId`, запрещена в appendOnly). */
export const updateRegistryRowBodySchema = z
  .object({
    customFields: customFieldValuesPatchMapSchema,
  })
  .strict();
export type UpdateRegistryRowBody = z.infer<typeof updateRegistryRowBodySchema>;

/** Аннулирование строки с обязательной причиной (`POST /registries/:id/rows/:rowId/void`). */
export const voidRegistryRowBodySchema = z
  .object({
    reason: z.string().trim().min(1).max(REGISTRY_LIMITS.voidReasonMax),
  })
  .strict();
export type VoidRegistryRowBody = z.infer<typeof voidRegistryRowBodySchema>;

/** Поиск строк реестра для выпадающего списка поля-ссылки (`GET /registries/:id/rows/lookup`). */
export const registryRowLookupQuerySchema = z
  .object({
    search: z.string().trim().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(REGISTRY_LIMITS.lookupLimit).default(25),
    includeVoided: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
  })
  .strict();
export type RegistryRowLookupQuery = z.infer<typeof registryRowLookupQuerySchema>;

/** Элемент выпадающего списка «ссылка на строку реестра». */
export const registryRowLookupItemSchema = z
  .object({
    id: z.uuid(),
    registryId: z.uuid(),
    label: z.string(),
    subtitle: z.string().nullable(),
    voidedAt: z.iso.datetime().nullable(),
  })
  .strict();
export type RegistryRowLookupItem = z.infer<typeof registryRowLookupItemSchema>;

/** Ответ lookup-поиска строк реестра. */
export const registryRowLookupResponseSchema = z
  .object({
    items: z.array(registryRowLookupItemSchema),
  })
  .strict();
export type RegistryRowLookupResponse = z.infer<typeof registryRowLookupResponseSchema>;

/** Сводка доступности вкладки «Автоматизация → Реестры» для текущего пользователя. */
export const registryAccessSummarySchema = z
  .object({
    hasAnyAccess: z.boolean(),
    canManage: z.boolean(),
  })
  .strict();
export type RegistryAccessSummary = z.infer<typeof registryAccessSummarySchema>;
