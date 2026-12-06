import { z } from 'zod';

import { customFieldKeySchema } from '../custom-fields/custom-field-key.js';
import { customFieldValueSchema } from '../custom-fields/custom-field-values.js';
import { conditionPredicateSchema } from '../workflows/condition-query.js';
import { indicatorFieldKeySchema } from './indicator-field-key.js';

/**
 * Контракты показателей типа папки (#865, ADR-0042, unified-model.md §11):
 * - Указатель (`pointer`) — выбирает одну задачу папки или одну строку реестра
 *   в рамке папки по правилу и выносит её значение на папку.
 * - Сводка (`summary`) — агрегат по задачам папки или строкам реестра в рамке
 *   папки (`count`, `ratio` «N из M», `all`, `any`, `sum`/`min`/`max`).
 *
 * Показатели только вычисляются системой: руками и шагами не редактируются.
 * В коде ядра нет терминов предметной области.
 */

export {
  INDICATOR_KEY_PREFIX,
  indicatorFieldKey,
  indicatorFieldKeySchema,
  indicatorIdOfKey,
  type IndicatorFieldKey,
} from './indicator-field-key.js';

/** Лимиты показателей на один тип папки. */
export const FOLDER_INDICATOR_LIMITS = {
  perKind: 15,
  nameLength: 80,
  typeIds: 20,
  wherePredicates: 10,
  matchPredicates: 10,
} as const;

/** Режим отбора задач указателя:
 *  - `active_or_issued` — «главная работа» (ADR-0042 п.5): сначала активные
 *    (результат не выдан и не отменена), если нет — последняя выданная;
 *  - `active_only` — только в работе (результат не выдан, не отменена);
 *  - `issued_only` — только с выданным результатом (`result_issued`);
 *  - `any_non_cancelled` — любая неотменённая задача папки. */
export const folderIndicatorPointerModeSchema = z.enum([
  'active_or_issued',
  'active_only',
  'issued_only',
  'any_non_cancelled',
]);
export type FolderIndicatorPointerMode = z.infer<typeof folderIndicatorPointerModeSchema>;

/** Порядок выбора одной задачи указателем (при равенстве — `number DESC, id DESC`). */
export const folderIndicatorTaskOrderSchema = z.enum([
  'newest',
  'oldest',
  'nearest_deadline',
  'latest_issued',
  'latest_updated',
]);
export type FolderIndicatorTaskOrder = z.infer<typeof folderIndicatorTaskOrderSchema>;

/** Порядок выбора одной строки реестра указателем. */
export const folderIndicatorRegistryOrderSchema = z.enum(['newest', 'oldest', 'latest_updated']);
export type FolderIndicatorRegistryOrder = z.infer<typeof folderIndicatorRegistryOrderSchema>;

/** Какое значение извлечь из найденной задачи указателем. */
export const folderIndicatorTaskExtractSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('stage') }),
  z.object({ kind: z.literal('task_ref') }),
  z.object({ kind: z.literal('deadline') }),
  z.object({ kind: z.literal('assignee') }),
  z.object({ kind: z.literal('field'), fieldId: z.uuid() }),
]);
export type FolderIndicatorTaskExtract = z.infer<typeof folderIndicatorTaskExtractSchema>;

/** Какое значение извлечь из найденной строки реестра указателем. */
export const folderIndicatorRegistryExtractSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('row_number') }),
  z.object({ kind: z.literal('field'), fieldId: z.uuid() }),
]);
export type FolderIndicatorRegistryExtract = z.infer<typeof folderIndicatorRegistryExtractSchema>;

/** Источник указателя: задачи этой папки или строки реестра в рамке папки. */
export const folderIndicatorPointerSourceSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('folder_tasks'),
    typeIds: z.array(z.uuid()).max(FOLDER_INDICATOR_LIMITS.typeIds).default([]),
    mode: folderIndicatorPointerModeSchema.default('active_or_issued'),
    order: folderIndicatorTaskOrderSchema.default('newest'),
    /** Порядок отбора во второй корзине (выданных) для режима `active_or_issued` (#557). */
    issuedOrder: folderIndicatorTaskOrderSchema.optional(),
    extract: folderIndicatorTaskExtractSchema.default({ kind: 'stage' }),
  }),
  z.object({
    kind: z.literal('registry_rows'),
    registryId: z.uuid(),
    order: folderIndicatorRegistryOrderSchema.default('newest'),
    extract: folderIndicatorRegistryExtractSchema,
  }),
]);
export type FolderIndicatorPointerSource = z.infer<typeof folderIndicatorPointerSourceSchema>;

/** Источник сводки: задачи этой папки или строки реестра в рамке папки. */
export const folderIndicatorSummarySourceSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('folder_tasks'),
    typeIds: z.array(z.uuid()).max(FOLDER_INDICATOR_LIMITS.typeIds).default([]),
  }),
  z.object({
    kind: z.literal('registry_rows'),
    registryId: z.uuid(),
  }),
]);
export type FolderIndicatorSummarySource = z.infer<typeof folderIndicatorSummarySourceSchema>;

/** Числовое поле агрегата сводки: атрибут `cf.<uuid>` или системные минуты задач (`spentMinutes` / `plannedMinutes`). */
export const folderIndicatorNumericFieldSchema = z.union([
  customFieldKeySchema,
  z.enum(['spentMinutes', 'plannedMinutes']),
]);
export type FolderIndicatorNumericField = z.infer<typeof folderIndicatorNumericFieldSchema>;

/** Агрегат сводки (общая выборка #635; при пустой базе `all` → `null`). */
export const folderIndicatorAggregateSchema = z.discriminatedUnion('fn', [
  z.object({ fn: z.literal('count') }),
  z.object({
    fn: z.literal('ratio'),
    match: z.array(conditionPredicateSchema).max(FOLDER_INDICATOR_LIMITS.matchPredicates),
  }),
  z.object({
    fn: z.literal('all'),
    match: z.array(conditionPredicateSchema).max(FOLDER_INDICATOR_LIMITS.matchPredicates),
  }),
  z.object({ fn: z.literal('any') }),
  z.object({ fn: z.literal('sum'), field: folderIndicatorNumericFieldSchema }),
  z.object({ fn: z.literal('min'), field: folderIndicatorNumericFieldSchema }),
  z.object({ fn: z.literal('max'), field: folderIndicatorNumericFieldSchema }),
]);
export type FolderIndicatorAggregate = z.infer<typeof folderIndicatorAggregateSchema>;

/** Определение показателя типа папки (хранится в `node_kinds.config.indicators`). */
export const folderIndicatorDefSchema = z.discriminatedUnion('kind', [
  z.object({
    id: z.uuid(),
    kind: z.literal('pointer'),
    name: z.string().trim().min(1).max(FOLDER_INDICATOR_LIMITS.nameLength),
    showInTree: z.boolean().default(false),
    source: folderIndicatorPointerSourceSchema,
    where: z
      .array(conditionPredicateSchema)
      .max(FOLDER_INDICATOR_LIMITS.wherePredicates)
      .default([]),
  }),
  z.object({
    id: z.uuid(),
    kind: z.literal('summary'),
    name: z.string().trim().min(1).max(FOLDER_INDICATOR_LIMITS.nameLength),
    showInTree: z.boolean().default(false),
    source: folderIndicatorSummarySourceSchema,
    where: z
      .array(conditionPredicateSchema)
      .max(FOLDER_INDICATOR_LIMITS.wherePredicates)
      .default([]),
    aggregate: folderIndicatorAggregateSchema,
  }),
]);
export type FolderIndicatorDef = z.infer<typeof folderIndicatorDefSchema>;

/** Список показателей типа папки без дублей id. */
export const folderIndicatorListSchema = z
  .array(folderIndicatorDefSchema)
  .max(FOLDER_INDICATOR_LIMITS.perKind)
  .refine((items) => new Set(items.map((item) => item.id)).size === items.length, {
    message: 'duplicate indicator id',
  });

/** Плоское скалярное значение `v` в материализованной ячейке (для SQL-сортировки и фильтров). */
const indicatorScalarValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  customFieldValueSchema,
  z.null(),
]);

/** Материализованное значение показателя папки (`project_nodes.indicator_values[<id>]`).
 *  Поле `v` — каноническое значение для SQL-фильтрации, сортировки, группировки и итогов;
 *  дополнительные поля несут готовую подпись/ссылку без N+1 запросов на клиенте. */
export const folderIndicatorValueSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('pointer_task'),
    v: indicatorScalarValueSchema,
    taskId: z.uuid(),
    taskNumber: z.number().int(),
    taskTitle: z.string(),
    stageId: z.uuid(),
    stageName: z.string(),
    stageColor: z.string().nullable(),
    systemState: z.string(),
    outcome: z.string().nullable(),
    resultIssued: z.boolean(),
    assigneeId: z.uuid().nullable(),
    assigneeName: z.string().nullable().optional(),
    deadline: z.iso.datetime().nullable(),
    /** Число остальных задач в той же приоритетной корзине («+N в работе»). */
    extraCount: z.number().int().min(0).default(0),
  }),
  z.object({
    kind: z.literal('pointer_registry'),
    v: indicatorScalarValueSchema,
    registryId: z.uuid(),
    rowId: z.uuid(),
    rowNumber: z.string().nullable().optional(),
  }),
  z.object({
    kind: z.literal('summary_number'),
    v: z.number().nullable(),
    total: z.number().int().min(0).optional(),
  }),
  z.object({
    kind: z.literal('summary_ratio'),
    /** Доля или количество совпадений — в `v` хранится число совпавших для сортировки/итогов. */
    v: z.number().int().min(0),
    matched: z.number().int().min(0),
    total: z.number().int().min(0),
  }),
  z.object({
    kind: z.literal('summary_bool'),
    v: z.boolean().nullable(),
    total: z.number().int().min(0),
  }),
  z.object({
    kind: z.literal('summary_value'),
    v: customFieldValueSchema.nullable(),
  }),
]);
export type FolderIndicatorValue = z.infer<typeof folderIndicatorValueSchema>;

/** Карта значений показателей папки по `indicatorId` (отсутствие или `null` — пусто). */
export const folderIndicatorValuesSchema = z.record(
  z.uuid(),
  folderIndicatorValueSchema.nullable(),
);
export type FolderIndicatorValues = z.infer<typeof folderIndicatorValuesSchema>;

/** Защитный re-export схемы ключа для потребителей. */
export const folderIndicatorKeySchema = indicatorFieldKeySchema;
