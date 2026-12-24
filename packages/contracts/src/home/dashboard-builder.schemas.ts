import { z } from 'zod';

import { CONDITION_LIMITS, conditionPredicateSchema } from '../workflows/condition-query.js';

/**
 * Контракты универсального No-Code BI-конструктора запросов и фильтров
 * полотна (#1466, эпик #40, Дополнение ADR-0058).
 * Вынесены в отдельный файл от `dashboard.schemas.ts` по I5.
 */

/** Сущности портала, доступные в конструкторе BI-запросов (12 доменов). */
export const biEntitySchema = z.enum([
  'tasks',
  'time_entries',
  'projects',
  'folders',
  'registry_rows',
  'letters',
  'transitions',
  'users',
  'absences',
  'counterparties',
  'files',
  'kb_pages',
]);
export type BiEntity = z.infer<typeof biEntitySchema>;

/** Функции агрегации конструктора BI-запросов. */
export const biAggregationFnSchema = z.enum([
  'count',
  'sum',
  'avg',
  'min',
  'max',
  'filled',
  'share_pct',
]);
export type BiAggregationFn = z.infer<typeof biAggregationFnSchema>;

/** Шаг временного бакета при группировке по дате. */
export const biDateBucketSchema = z.enum(['day', 'week', 'month', 'quarter', 'year']);
export type BiDateBucket = z.infer<typeof biDateBucketSchema>;

/** Одна мера (показатель) в запросе конструктора (например, «План часов» или «Факт часов»). */
export const biMeasureSchema = z.object({
  fn: biAggregationFnSchema,
  /** Системный ключ поля или `cf.<uuid>` / `ind.<uuid>`; для `count` не требуется. */
  field: z.string().trim().min(1).max(80).optional(),
  /** Пользовательская подпись серии на графике / в сводной таблице. */
  label: z.string().trim().max(80).optional(),
});
export type BiMeasure = z.infer<typeof biMeasureSchema>;

/** Ось группировки (категория или временной ряд). */
export const biGroupBySchema = z.object({
  field: z.string().trim().min(1).max(80),
  dateBucket: biDateBucketSchema.optional(),
});
export type BiGroupBy = z.infer<typeof biGroupBySchema>;

/** Направление сортировки результатов конструктора. */
export const biSortBySchema = z.enum(['value_desc', 'value_asc', 'label_asc', 'label_desc']);
export type BiSortBy = z.infer<typeof biSortBySchema>;

/** Декларативная спецификация свободного BI-запроса (No-Code Query Builder). */
export const biBuilderQuerySchema = z.object({
  entity: biEntitySchema,
  /** Обязателен при `entity === 'registry_rows'`. */
  registryId: z.uuid().optional(),
  /** 1..3 показателя (для сравнительных и комбинированных графиков вроде «План vs Факт»). */
  measures: z.array(biMeasureSchema).min(1).max(3),
  /** Основная группировка (ось X / строки Pivot). */
  groupBy: biGroupBySchema.optional(),
  /** Второй разрез (цвет серий в Stacked/Grouped/Heatmap или колонки Pivot). */
  seriesBy: biGroupBySchema.optional(),
  /** Фильтры виджета на едином языке предикатов #635 (конъюнкция И). */
  where: z.array(conditionPredicateSchema).max(CONDITION_LIMITS.predicates).default([]),
  sortBy: biSortBySchema.default('value_desc'),
  limit: z.number().int().min(3).max(50).default(12),
  /** Колонки для табличного виджета `table` (до 10). */
  columns: z.array(z.string().trim().min(1).max(80)).max(10).optional(),
  /** Поле даты, по которому применяется период дашборда (по умолчанию системная дата сущности, #1616). */
  dateField: z.string().trim().min(1).max(80).optional(),
});
export type BiBuilderQuery = z.infer<typeof biBuilderQuerySchema>;

/** Принудительная рамка контекста полотна (не снимается пользователем при просмотре). */
export const dashboardScopeContextSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('company') }),
  z.object({ kind: z.literal('personal') }),
  z.object({ kind: z.literal('project'), projectId: z.uuid() }),
  z.object({ kind: z.literal('portfolio'), portfolioId: z.uuid().optional() }),
]);
export type DashboardScopeContext = z.infer<typeof dashboardScopeContextSchema>;

/** Произвольный диапазон дат для периода `custom` (по часовому поясу компании). */
export const dashboardCustomRangeSchema = z.object({
  from: z.iso.date(),
  to: z.iso.date(),
});
export type DashboardCustomRange = z.infer<typeof dashboardCustomRangeSchema>;

/** Настройка выпадающего глобального фильтра шапки отчёта. */
export const dashboardGlobalFilterConfigSchema = z.object({
  id: z.string().min(1).max(64),
  dimension: z.enum([
    'portfolioId',
    'projectId',
    'departmentId',
    'userId',
    'taskTypeId',
    'taskStatus',
    'taskPriority',
    'letterDirection',
    'absenceType',
    'customField',
  ]),
  /** Для `dimension === 'customField'` — ключ `cf.<uuid>`. */
  fieldKey: z.string().trim().min(1).max(80).optional(),
  label: z.string().trim().max(60).optional(),
  defaultValue: z.string().trim().max(120).optional(),
});
export type DashboardGlobalFilterConfig = z.infer<typeof dashboardGlobalFilterConfigSchema>;

/** Тип поля для UI-подсказок конструктора BI-запросов. */
export const biFieldValueKindSchema = z.enum([
  'text',
  'number',
  'money',
  'duration',
  'date',
  'boolean',
  'enum',
  'user',
  'department',
  'project',
  'folder',
  'counterparty',
  'stage',
  'type',
]);
export type BiFieldValueKind = z.infer<typeof biFieldValueKindSchema>;

/** Описание одного доступного поля сущности для редактора BI-конструктора. */
export const biBuilderFieldMetaSchema = z.object({
  key: z.string().min(1).max(80),
  label: z.string().min(1).max(120),
  valueKind: biFieldValueKindSchema,
  groupable: z.boolean(),
  aggregatable: z.boolean(),
  filterable: z.boolean(),
  group: z.enum(['system', 'custom_field', 'indicator', 'ancestor']).default('system'),
});
export type BiBuilderFieldMeta = z.infer<typeof biBuilderFieldMetaSchema>;

/** Схема доступных сущностей и полей для конструктора (`GET /reports/builder/schema`). */
export const biBuilderEntitySchemaMetaSchema = z.object({
  entity: biEntitySchema,
  label: z.string().min(1),
  available: z.boolean(),
  fields: z.array(biBuilderFieldMetaSchema),
});
export type BiBuilderEntitySchemaMeta = z.infer<typeof biBuilderEntitySchemaMetaSchema>;

/** Справочник доступных реестров для выбора в конструкторе. */
export const biBuilderRegistryOptionSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1),
  fields: z.array(biBuilderFieldMetaSchema),
});
export type BiBuilderRegistryOption = z.infer<typeof biBuilderRegistryOptionSchema>;

/** Ответ `GET /reports/builder/schema`. */
export const biBuilderSchemaResponseSchema = z.object({
  entities: z.array(biBuilderEntitySchemaMetaSchema),
  registries: z.array(biBuilderRegistryOptionSchema),
});
export type BiBuilderSchemaResponse = z.infer<typeof biBuilderSchemaResponseSchema>;
