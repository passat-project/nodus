import { z } from 'zod';

import { letterJournalExportParamsSchema } from '../correspondence/outgoing-constants.js';
import { customFieldKeySchema } from '../custom-fields/custom-field-key.js';
import { customFieldRefSchema } from '../custom-fields/custom-field-refs.js';
import { customFieldValuesSchema } from '../custom-fields/custom-field-values.js';
import { ancestorFieldKeySchema } from '../projects/ancestor-field-key.js';
import { folderIndicatorValuesSchema } from '../projects/folder-indicator.schemas.js';
import { indicatorFieldKeySchema } from '../projects/indicator-field-key.js';
import { cursorQuerySchema } from '../pagination/paginated.schema.js';
import { CONDITION_LIMITS, conditionPredicateSchema } from '../workflows/condition-query.js';
import {
  filterTreeBodySchema,
  filterTreeQueryParam,
  type FilterGroup,
} from './filter-query.schemas.js';

/**
 * Расширенный фильтр и виды списков (#435, unified-model §7/§12): список —
 * не реестр и не раздел «Виды»; вид — СОХРАНЁННАЯ настройка списка (условия,
 * колонки, группировка, итоги). Условия строки — предикаты общей выборки
 * #635 (субъект «сам(á) запись», конъюнкция): второго языка условий нет.
 * Фильтр, сортировка, группировка и итоги считает СЕРВЕР по всей выборке
 * («сервер проверяет сам»/«списки считаются на сервере»), видимость строк —
 * одна с карточками; порядок детерминирован (NULLS LAST + id).
 */

export const LIST_VIEW_LIMITS = {
  /** Условий фильтра списка (И) — как предикаты выборки #635. */
  predicates: CONDITION_LIMITS.predicates,
  /** Колонок в виде (системные + атрибуты). */
  columns: 50,
  /** Полей сортировки (детерминированный tie-break по id — всегда). */
  sort: 2,
  /** Итогов (считаются по всей видимой выборке). */
  totals: 6,
  /** Строк синхронной выгрузки CSV; больше — фоновая очередь (#435). */
  csvSyncRows: 1000,
  /** Потолок строк выгрузки вообще (фоновая включительно): свыше — 422,
   *  выборку сужают фильтром (эксплуатация: память и диск не бездонны). */
  csvMaxRows: 100_000,
  /** Одновременных фоновых выгрузок на пользователя (queued + running). */
  exportActivePerUser: 3,
  /** Дней жизни записи и файла выгрузки (чистка при каждом новом заказе). */
  exportTtlDays: 7,
} as const;

/** CSV-выгрузка (#435): русский Excel — UTF-8 c BOM и «;». */
export const CSV_EXPORT = {
  bom: '\uFEFF',
  delimiter: ';',
} as const;

/** Строки списков, журналов и календаря портала (#435, #636, #1319). */
export const listEntitySchema = z.enum([
  'task',
  'letter',
  'folder',
  'registry_row',
  'project',
  'employee',
  'absence',
  'counterparty',
  'meeting',
  'resource_booking',
  'resource_type',
  'storage',
]);
export type ListEntity = z.infer<typeof listEntitySchema>;

/** Сущности, поддерживающие потоковую выгрузку CSV через `POST /views/export`. */
export const EXPORTABLE_LIST_ENTITIES = ['task', 'letter', 'folder', 'registry_row'] as const;
export type ExportableListEntity = (typeof EXPORTABLE_LIST_ENTITIES)[number];

/** Проверяет, поддерживает ли сущность CSV-выгрузку через `POST /views/export`. */
export function isExportableListEntity(entity: ListEntity): entity is ExportableListEntity {
  return (EXPORTABLE_LIST_ENTITIES as readonly string[]).includes(entity);
}

/** Системные поля списков (сводный словарь по 12 сущностям; применимость по сущности —
 *  картой ниже). `decidedBy`/`decidedAt` — «кто решил / когда» из журнала переходов (#435). */
export const listSystemFieldSchema = z.enum([
  'number',
  'title',
  'stage',
  'deadline',
  'createdAt',
  'assignee',
  'type',
  'project',
  'folder',
  'decidedBy',
  'decidedAt',
  'systemState',
  'completedAt',
  'creator',
  'outcome',
  'resultIssued',
  'regNumber',
  'regDate',
  'correspondent',
  'sentAt',
  'subject',
  'executor',
  'resolver',
  'author',
  'signedBy',
  'receiptMethod',
  'sendMethod',
  'assignmentsCount',
  'spentMinutes',
  'name',
  'kind',
  'task',
  'code',
  'portfolio',
  'archived',
  'manager',
  'participant',
  'fullName',
  'email',
  'department',
  'position',
  'status',
  'user',
  'hasAbsence',
  'dateFrom',
  'dateTo',
  'shortName',
  'unp',
  'address',
  'rsvpStatus',
  'organizer',
  'attendee',
  'resource',
  'visibility',
  'repeating',
  'typeId',
  'resourceId',
  'holderUserId',
  'ownerUserId',
  'resourceStatus',
  'openEnded',
  'linkedToMeeting',
  'module',
  'owner',
  'mimeGroup',
  'sizeBytes',
]);
export type ListSystemField = z.infer<typeof listSystemFieldSchema>;

/** Системные поля, имеющие смысл у сущности списка: чего нет — панель не
 *  предлагает, серверное указание чужого — 422. */
export const LIST_SYSTEM_FIELDS_BY_ENTITY = {
  task: [
    'number',
    'title',
    'stage',
    'deadline',
    'createdAt',
    'assignee',
    'type',
    'project',
    'folder',
    'decidedBy',
    'decidedAt',
    'systemState',
    'completedAt',
    'creator',
    'outcome',
    'resultIssued',
  ],
  letter: [
    'regNumber',
    'regDate',
    'correspondent',
    'subject',
    'sentAt',
    'createdAt',
    'deadline',
    'assignee',
    'executor',
    'resolver',
    'author',
    'signedBy',
    'receiptMethod',
    'sendMethod',
    'assignmentsCount',
    'spentMinutes',
    'type',
    'project',
    'stage',
  ],
  folder: ['name', 'kind', 'createdAt'],
  registry_row: ['createdAt', 'author', 'project', 'folder', 'task'],
  project: [
    'code',
    'name',
    'type',
    'stage',
    'portfolio',
    'archived',
    'manager',
    'participant',
    'createdAt',
  ],
  employee: ['fullName', 'email', 'department', 'position', 'manager', 'status', 'createdAt'],
  absence: ['user', 'department', 'type', 'status', 'hasAbsence', 'dateFrom', 'dateTo'],
  counterparty: ['shortName', 'fullName', 'unp', 'address', 'archived', 'createdAt'],
  meeting: ['title', 'rsvpStatus', 'organizer', 'attendee', 'resource', 'visibility', 'repeating'],
  resource_booking: [
    'title',
    'typeId',
    'resourceId',
    'status',
    'holderUserId',
    'ownerUserId',
    'resourceStatus',
    'openEnded',
    'linkedToMeeting',
  ],
  resource_type: ['name', 'archived'],
  storage: ['module', 'owner', 'mimeGroup', 'sizeBytes', 'createdAt'],
} as const satisfies Record<ListEntity, readonly ListSystemField[]>;

/** Поле списка — системный ключ, атрибут `cf.<uuid>`, показатель папки `ind.<uuid>`
 *  или ближайшая родительская папка вида `ancestor.<kindId>` (#469). */
export const listFieldSchema = z.union([
  listSystemFieldSchema,
  customFieldKeySchema,
  indicatorFieldKeySchema,
  ancestorFieldKeySchema,
]);
export type ListField = z.infer<typeof listFieldSchema>;

/** Фильтр списка: конъюнкция предикатов общей выборки по самой записи. */
export const listFilterSchema = z
  .array(conditionPredicateSchema)
  .max(LIST_VIEW_LIMITS.predicates)
  .default([]);
export type ListFilter = z.infer<typeof listFilterSchema>;

/** Направление сортировки. Пустые значения — всегда в конец (NULLS LAST),
 *  детерминированность — tie-break по id сервера. */
export const listSortDirSchema = z.enum(['asc', 'desc']);
export const listSortSchema = z.object({
  field: listFieldSchema,
  dir: listSortDirSchema,
});
export type ListSort = z.infer<typeof listSortSchema>;

/** Группировка списка по одному полю: группы (ключ, счётчик, итоги) считает
 *  сервер по всей выборке; строки идут отсортированными по полю группировки
 *  первыми — постраничная догрузка не рушит состав групп. */
export const listGroupSchema = z.object({ field: listFieldSchema });
export type ListGroup = z.infer<typeof listGroupSchema>;

/** Итог по всей видимой выборке: количество строк, числовой агрегат или число заполненных значений поля. */
export const listTotalSchema = z.discriminatedUnion('fn', [
  z.object({ fn: z.literal('count') }),
  z.object({ fn: z.enum(['sum', 'min', 'max', 'filled']), field: listFieldSchema }),
]);
export type ListTotal = z.infer<typeof listTotalSchema>;

/** Колонка вида: поле + личная геометрия (ширина фиксируется персональными
 *  настройками пользователя, вид хранит состав и порядок). */
export const listViewColumnSchema = z.object({
  field: listFieldSchema,
});
export type ListViewColumn = z.infer<typeof listViewColumnSchema>;

/** Расширение запроса списка (#435): фильтр/сортировка/группировка/итоги
 *  поверх существующих курсорных списков задач/писем/папок. */
export const listQueryExtSchema = z.object({
  filter: listFilterSchema,
  sort: z.array(listSortSchema).max(LIST_VIEW_LIMITS.sort).default([]),
  group: listGroupSchema.optional(),
  totals: z.array(listTotalSchema).max(LIST_VIEW_LIMITS.totals).default([]),
});
export type ListQueryExt = z.infer<typeof listQueryExtSchema>;

/** Группа выдачи: ключ (значение поля группировки, null — «без значения»),
 *  счётчик строк и итоги по группе. */
export const listGroupBucketSchema = z.object({
  key: z.union([z.string(), z.number()]).nullable(),
  count: z.number().int().min(0),
  totals: z.array(
    z.object({ fn: z.string(), value: z.union([z.string(), z.number()]).nullable() }),
  ),
});
export type ListGroupBucket = z.infer<typeof listGroupBucketSchema>;

/** Рамка фильтра (#435, #1319: «рамку снять нельзя»): журнал раздела (с опциональным
 *  `viewKey` поверхности), проект, тип по умолчанию или реестр. */
export const listViewScopeSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('journal'),
    viewKey: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .regex(/^[a-z0-9._-]+$/)
      .optional(),
  }),
  z.object({ kind: z.literal('project'), projectId: z.uuid() }),
  z.object({ kind: z.literal('type_default'), typeId: z.uuid() }),
  z.object({ kind: z.literal('registry'), registryId: z.uuid() }),
]);
export type ListViewScope = z.infer<typeof listViewScopeSchema>;

/** Уровень сохранённого фильтра: личный, проектный общий, список типа по умолчанию
 *  или общекомпанейский фильтр (только Администратор, #1319). */
export const listViewLevelSchema = z.enum(['personal', 'project', 'type_default', 'company']);
export type ListViewLevel = z.infer<typeof listViewLevelSchema>;

/** Сохранённый фильтр — единая серверная настройка списка (#435, #1319). */
export const savedViewSchema = z.object({
  id: z.uuid(),
  name: z.string().trim().min(1).max(100),
  entity: listEntitySchema,
  scope: listViewScopeSchema,
  level: listViewLevelSchema,
  filter: listFilterSchema,
  /** Дерево условий 2-уровневого фильтра И/ИЛИ (#1319). */
  filterTree: filterTreeBodySchema.optional(),
  /** Закреплены ли за фильтром колонки и сортировка (по умолчанию `false`). */
  includeColumns: z.boolean().default(false),
  sort: z.array(listSortSchema).max(LIST_VIEW_LIMITS.sort).default([]),
  group: listGroupSchema.optional(),
  totals: z.array(listTotalSchema).max(LIST_VIEW_LIMITS.totals).default([]),
  columns: z.array(listViewColumnSchema).max(LIST_VIEW_LIMITS.columns).default([]),
  createdAt: z.iso.datetime(),
  createdBy: z.uuid().nullable(),
});
export type SavedView = z.infer<typeof savedViewSchema>;

export const createSavedViewBodySchema = z.object({
  name: z.string().trim().min(1).max(100),
  entity: listEntitySchema,
  scope: listViewScopeSchema,
  /** Уровень настройки: в журнале — личная или общая компании (только Админ), у типа —
   *  `type_default`, в проекте — личная или общая проектная. */
  level: listViewLevelSchema.optional(),
  filter: listFilterSchema,
  filterTree: filterTreeBodySchema.optional(),
  includeColumns: z.boolean().optional(),
  sort: z.array(listSortSchema).max(LIST_VIEW_LIMITS.sort).default([]),
  group: listGroupSchema.optional(),
  totals: z.array(listTotalSchema).max(LIST_VIEW_LIMITS.totals).default([]),
  columns: z.array(listViewColumnSchema).max(LIST_VIEW_LIMITS.columns).default([]),
});
export type CreateSavedViewBody = z.infer<typeof createSavedViewBodySchema>;

/** Правка настройки: частичная замена разделов. Явные опциональные поля БЕЗ `.default()`. */
export const updateSavedViewBodySchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  entity: listEntitySchema.optional(),
  scope: listViewScopeSchema.optional(),
  level: listViewLevelSchema.optional(),
  filter: listFilterSchema.optional(),
  /** `null` — очистить сохранённое дерево условий; `undefined` — не трогать. */
  filterTree: filterTreeBodySchema.nullable().optional(),
  includeColumns: z.boolean().optional(),
  sort: z.array(listSortSchema).max(LIST_VIEW_LIMITS.sort).optional(),
  /** `null` — снять группировку. */
  group: listGroupSchema.nullable().optional(),
  totals: z.array(listTotalSchema).max(LIST_VIEW_LIMITS.totals).optional(),
  columns: z.array(listViewColumnSchema).max(LIST_VIEW_LIMITS.columns).optional(),
});
export type UpdateSavedViewBody = z.infer<typeof updateSavedViewBodySchema>;

/** Выгрузка CSV текущей выборки и колонок (#435, #1319). */
export const createListExportBodySchema = z.object({
  entity: listEntitySchema,
  scope: listViewScopeSchema,
  filter: listFilterSchema,
  filterTree: filterTreeBodySchema.optional(),
  viewId: z.uuid().optional(),
  sort: z.array(listSortSchema).max(LIST_VIEW_LIMITS.sort).default([]),
  columns: z.array(listViewColumnSchema).min(1).max(LIST_VIEW_LIMITS.columns),
  /** Параметры журнала писем (#465): вкладка, пресет, поиск и фильтры. */
  letterJournal: letterJournalExportParamsSchema.optional(),
});
export type CreateListExportBody = z.infer<typeof createListExportBodySchema>;

export const listExportStatusSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('queued') }),
  z.object({ status: z.literal('running') }),
  z.object({ status: z.literal('done'), fileId: z.uuid(), url: z.string() }),
  z.object({ status: z.literal('failed'), error: z.string() }),
]);
export type ListExportStatus = z.infer<typeof listExportStatusSchema>;

/** Ответ POST /views/export (#435): ≤1000 строк — файл готов в том же
 *  запросе (done + подписанная ссылка выдачи), больше — фоновая очередь
 *  (queued + exportId статуса). Тело запроса идемпотентно
 *  (Idempotency-Key): реплей возвращает первый статус, файл не плодится. */
export const createListExportResultSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('done'), fileId: z.uuid(), url: z.string() }),
  z.object({ status: z.literal('queued'), exportId: z.uuid() }),
]);
export type CreateListExportResult = z.infer<typeof createListExportResultSchema>;

/** Значение одного итога (общего или в группе). */
export const listTotalValueSchema = z.object({
  fn: z.string(),
  value: z.union([z.string(), z.number()]).nullable(),
});
export type ListTotalValue = z.infer<typeof listTotalValueSchema>;

/** Ответ списка с расширением (#435): сверх `{ items, nextCursor }` —
 *  группы и итоги, посчитанные сервером по всей видимой выборке (поля
 *  присутствуют, только когда их запросили). */
export function listResultSchema<T extends z.ZodType>(itemSchema: T) {
  return z.object({
    items: z.array(itemSchema),
    nextCursor: z.string().min(1).nullable(),
    groups: z.array(listGroupBucketSchema).optional(),
    totals: z.array(listTotalValueSchema).optional(),
  });
}

export interface ListResult<T> {
  items: T[];
  nextCursor: string | null;
  groups?: ListGroupBucket[];
  totals?: ListTotalValue[];
}

/** Строка списка папок проекта (#435: список папок как вкладка-список).
 *  Значения атрибутов — в customFields по id определения; ссылки гидрирует
 *  клиент из реестра определений и своих данных. */
export const folderListItemSchema = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  parentId: z.uuid().nullable(),
  kindId: z.uuid(),
  name: z.string(),
  /** Вычисленная подпись папки по шаблону вида (`titleFormula`), если задана (#557). */
  displayTitle: z.string().optional(),
  code: z.string().nullable(),
  customFields: customFieldValuesSchema,
  /** Гидратированные ссылки значений атрибутов (справочники, сотрудники, подразделения, #469). */
  customFieldRefs: z.array(customFieldRefSchema).optional(),
  /** Материализованные показатели папки (#865, ADR-0042): только чтение. */
  indicatorValues: folderIndicatorValuesSchema.optional(),
  /** Ближайшие родительские папки по типам внутри проекта (`kindId → { id, name }`, #469). */
  ancestors: z.record(z.uuid(), z.object({ id: z.uuid(), name: z.string() })).optional(),
  createdAt: z.iso.datetime(),
});
export type FolderListItem = z.infer<typeof folderListItemSchema>;

/** Транспорт расширения в query-параметрах GET (#435): JSON в urlencoded-
 *  строке — `?filter=%5B...%5D&sort=...&group=...&totals=...`. Честный JSON
 *  (не реляная кодировка): ext — объекты контракта, а не плоские фильтры
 *  `filter[поле]` из api-conventions. Общий парсер для задач, писем, папок. */
export function jsonQueryParam<T extends z.ZodType>(schema: T, maxBytes = 8192) {
  return z
    .string()
    .max(maxBytes)
    .transform((raw, ctx) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        ctx.addIssue({ code: 'custom', message: 'invalid JSON' });
        return z.NEVER;
      }
      const result = schema.safeParse(parsed);
      if (!result.success) {
        ctx.addIssue({ code: 'custom', message: 'invalid ext payload' });
        return z.NEVER;
      }
      return result.data;
    });
}

/** Query-параметры списка папок проекта (#435, #1319). */
export const listFoldersQuerySchema = cursorQuerySchema.extend({
  filter: jsonQueryParam(listFilterSchema).optional(),
  filterTree: filterTreeQueryParam.optional(),
  viewId: z.uuid().optional(),
  sort: jsonQueryParam(z.array(listSortSchema).max(LIST_VIEW_LIMITS.sort)).optional(),
  group: jsonQueryParam(listGroupSchema).optional(),
  totals: jsonQueryParam(z.array(listTotalSchema).max(LIST_VIEW_LIMITS.totals)).optional(),
});
export type ListFoldersQuery = z.infer<typeof listFoldersQuerySchema>;

/** Query-параметры расширения списка: каждый необязателен, вместе —
 *  listQueryExtSchema + `filterTree` / `viewId` (#1319). */
export const listQueryExtParamsSchema = z.object({
  filter: jsonQueryParam(listFilterSchema),
  filterTree: filterTreeQueryParam,
  viewId: z.uuid(),
  sort: jsonQueryParam(z.array(listSortSchema).max(LIST_VIEW_LIMITS.sort)),
  group: jsonQueryParam(listGroupSchema),
  totals: jsonQueryParam(z.array(listTotalSchema).max(LIST_VIEW_LIMITS.totals)),
});
export type ListQueryExtParams = {
  filter?: ListFilter;
  filterTree?: FilterGroup;
  viewId?: string;
  sort?: ListSort[];
  group?: ListGroup;
  totals?: ListTotal[];
};

/** Расширение присутствует в запросе? (выбор пути: ext-конвейер или прежний список). */
export function hasListExt(q: ListQueryExtParams): boolean {
  return (
    q.filter !== undefined ||
    q.filterTree !== undefined ||
    q.viewId !== undefined ||
    q.sort !== undefined ||
    q.group !== undefined ||
    q.totals !== undefined
  );
}

/** Нормализация params → ListQueryExt (умолчания как в контракте). */
export function toListQueryExt(q: ListQueryExtParams): ListQueryExt {
  return {
    filter: q.filter ?? [],
    sort: q.sort ?? [],
    group: q.group,
    totals: q.totals ?? [],
  };
}
