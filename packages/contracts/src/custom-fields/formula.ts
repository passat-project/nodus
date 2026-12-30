import { z } from 'zod';

/**
 * Формулы в ячейках атрибутов (#632, ADR-0037 п.3): формула — способ
 * заполнить ячейку, не тип атрибута. Ячейка хранит значение ИЛИ формулу;
 * результат формулы материализуется обычным значением атрибута, поэтому
 * фильтры, ссылки, события и виды читают его без специальных веток.
 *
 * Язык — типизированный AST из плашек редактора (не строка Excel):
 * адресация атрибутов по внутреннему `number` (переименование ничего не
 * ломает), хранение — JSON. Одна грамматика для веба, моков и сервера
 * (исключение patterns.md): редактор, валидатор и движок читают одни и те
 * же лимиты, матрицу источников и каталог функций.
 */

/** Вид записи-носителя формулы (задача, письмо, папка, проект или строка реестра). */
export const formulaHostKindSchema = z.enum(['task', 'letter', 'node', 'project', 'registry_row']);
export type FormulaHostKind = z.infer<typeof formulaHostKindSchema>;

/** Сущность, у которой читается системное поле (#632, #1808): носители
 *  формул + сотрудник (`employee` — только источник, не носитель ячейки). */
export const formulaEntitySchema = z.enum([
  'task',
  'letter',
  'node',
  'project',
  'registry_row',
  'employee',
]);
export type FormulaEntity = z.infer<typeof formulaEntitySchema>;

/** Роль сотрудника у записи-источника для источника `record_user` (#1808 Р2). */
export const recordUserRoleSchema = z.enum([
  'creator',
  'assignee',
  'executor',
  'resolver',
  'addressee',
  'manager',
  'createdBy',
]);
export type RecordUserRole = z.infer<typeof recordUserRoleSchema>;

/** Тип значения формулы (статический тайпинг до вычисления). `ref` — id
 *  записи/сотрудника/подразделения/контрагента, `list` — массив id. */
export const formulaValueTypeSchema = z.enum([
  'number',
  'string',
  'boolean',
  'date',
  'datetime',
  'money',
  'ref',
  'list',
]);
export type FormulaValueType = z.infer<typeof formulaValueTypeSchema>;

/** Оператор AST. Символы для показа — i18n `ui.formulas.operators`. */
export const formulaOperatorSchema = z.enum([
  'add',
  'sub',
  'mul',
  'div',
  'concat',
  'eq',
  'ne',
  'lt',
  'le',
  'gt',
  'ge',
]);
export type FormulaOperator = z.infer<typeof formulaOperatorSchema>;

/** Источники одного значения (одна запись). `folder_nearest` — ближайшая
 *  папка нужного вида (включая саму запись, если она папка этого вида);
 *  `folder_chain` — вся цепочка папок от корня (агрегат, см. ниже);
 *  `ref_field` — запись или сотрудник по атрибуту-ссылке;
 *  `current_user` — действующий пользователь (окна/ветки/кнопки, #1808);
 *  `record_user` — сотрудник роли текущей записи (автор/ответственный/…, #1808). */
export const formulaSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('self') }).strict(),
  z.object({ kind: z.literal('parent_task') }).strict(),
  z.object({ kind: z.literal('folder_nearest'), kindId: z.uuid() }).strict(),
  z.object({ kind: z.literal('folder_chain'), kindId: z.uuid() }).strict(),
  z.object({ kind: z.literal('project') }).strict(),
  z.object({ kind: z.literal('company') }).strict(),
  z.object({ kind: z.literal('ref_field'), field: z.number().int().min(1) }).strict(),
  z.object({ kind: z.literal('related'), selector: z.lazy(() => formulaSelectorSchema) }).strict(),
  z.object({ kind: z.literal('current_user') }).strict(),
  z.object({ kind: z.literal('record_user'), role: recordUserRoleSchema }).strict(),
]);
export type FormulaSource = z.infer<typeof formulaSourceSchema>;

/** Направление связи при выборке «связанные» (from → to в `task_relations`). */
export const formulaRelationDirectionSchema = z.enum(['out', 'in', 'both']);
export type FormulaRelationDirection = z.infer<typeof formulaRelationDirectionSchema>;

/** Вид связи задач (зеркало `task_relations.kind`). */
export const formulaRelationKindSchema = z.enum(['relates', 'blocks', 'precedes', 'duplicates']);
export type FormulaRelationKind = z.infer<typeof formulaRelationKindSchema>;

/** Селектор связанных записей: подзадачи, связи, задачи папки. */
export const formulaSelectorSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('subtasks') }).strict(),
  z
    .object({
      kind: z.literal('relations'),
      relation: formulaRelationKindSchema,
      direction: formulaRelationDirectionSchema,
    })
    .strict(),
  z.object({ kind: z.literal('node_tasks') }).strict(),
]);
export type FormulaSelector = z.infer<typeof formulaSelectorSchema>;

/** Откуда берётся выборка агрегата: связанные записи или цепочка папок. */
export const formulaAggregateFromSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('related'), selector: z.lazy(() => formulaSelectorSchema) }).strict(),
  z.object({ kind: z.literal('folder_chain'), kindId: z.uuid() }).strict(),
]);
export type FormulaAggregateFrom = z.infer<typeof formulaAggregateFromSchema>;

/** Функции-агрегаты (9): «все / хотя бы одна / сколько / последняя / сумма /
 *  уникальные / минимум / максимум / среднее». */
export const formulaAggregateFnSchema = z.enum([
  'every',
  'some',
  'count',
  'last',
  'sum',
  'unique',
  'min',
  'max',
  'avg',
]);
export type FormulaAggregateFn = z.infer<typeof formulaAggregateFnSchema>;

/** Идентификаторы функций V1 + `contains` («СОДЕРЖИТ», #1808 Р1). */
export const formulaFunctionIdSchema = z.enum([
  'if',
  'and',
  'or',
  'not',
  'contains',
  'round',
  'roundup',
  'rounddown',
  'abs',
  'left',
  'right',
  'len',
  'text',
  'year',
  'month',
  'day',
  'datedif',
  'is_day_off',
]);
export type FormulaFunctionId = z.infer<typeof formulaFunctionIdSchema>;

/** Узел AST: литерал, поле, системное поле, операция, функция, агрегат или ВПР по реестру (#636). */
export type FormulaNode =
  | FormulaLiteral
  | FormulaFieldRef
  | FormulaSystemField
  | FormulaOperation
  | FormulaCall
  | FormulaAggregate
  | FormulaRegistryLookup;

/** Поиск строки реестра по значению или интервалу (аналог ВПР, #636). */
export interface FormulaRegistryLookup {
  kind: 'registry_lookup';
  registryId: string;
  mode: 'exact' | 'interval';
  lookup: FormulaNode;
  matchAttr: number;
  upperAttr?: number;
  returnAttr: number;
  scope?: 'all' | 'project' | 'folder';
}

export interface FormulaLiteral {
  kind: 'literal';
  value: number | string | boolean;
}

export interface FormulaFieldRef {
  kind: 'field';
  source: FormulaSource;
  /** Внутренний номер атрибута (стабильный адрес, Р2 #631). */
  number: number;
  /** Снимок имени на момент вставки плашки: переименование не ломает
   *  формулу, а удалённый атрибут показывается в редакторе своим именем. */
  name?: string;
}

export interface FormulaSystemField {
  kind: 'system';
  source: FormulaSource;
  entity: FormulaEntity;
  /** Ключ системного поля (`title`, `deadline`, `regNumber`…). */
  key: string;
  /** Снимок подписи для плашки редактора. */
  name?: string;
}

export interface FormulaOperation {
  kind: 'op';
  op: FormulaOperator;
  args: FormulaNode[];
}

export interface FormulaCall {
  kind: 'call';
  fn: FormulaFunctionId;
  args: FormulaNode[];
}

export interface FormulaAggregate {
  kind: 'aggregate';
  from: FormulaAggregateFrom;
  fn: FormulaAggregateFn;
  /** Атрибут выборки; у «сколько» не нужен. */
  field?: number;
  /** Условие по записи выборки: `self` внутри фильтра — сама запись. */
  filter?: FormulaNode;
}

const literalSchema = z
  .object({
    kind: z.literal('literal'),
    value: z.union([
      z.number().finite(),
      // Верхняя граница схемы — потолок long_text; продуктовый лимит
      // литерала (500) проверяет checkFormulaShape точным кодом literal_text.
      z.string().max(5000),
      z.boolean(),
    ]),
  })
  .strict();

const fieldRefSchema = z
  .object({
    kind: z.literal('field'),
    source: z.lazy(() => formulaSourceSchema),
    number: z.number().int().min(1),
    name: z.string().min(1).max(60).optional(),
  })
  .strict();

const systemFieldSchema = z
  .object({
    kind: z.literal('system'),
    source: z.lazy(() => formulaSourceSchema),
    entity: formulaEntitySchema,
    key: z.string().min(1).max(40),
    name: z.string().min(1).max(60).optional(),
  })
  .strict();

const operationSchema = z
  .object({
    kind: z.literal('op'),
    op: formulaOperatorSchema,
    args: z
      .array(z.lazy(() => nodeSchema))
      .min(1)
      .max(10),
  })
  .strict();

const callSchema = z
  .object({
    kind: z.literal('call'),
    fn: formulaFunctionIdSchema,
    args: z.array(z.lazy(() => nodeSchema)).max(10),
  })
  .strict();

const aggregateSchema = z
  .object({
    kind: z.literal('aggregate'),
    from: z.lazy(() => formulaAggregateFromSchema),
    fn: formulaAggregateFnSchema,
    field: z.number().int().min(1).optional(),
    filter: z.lazy(() => nodeSchema).optional(),
  })
  .strict();

const registryLookupSchema = z
  .object({
    kind: z.literal('registry_lookup'),
    registryId: z.uuid(),
    mode: z.enum(['exact', 'interval']),
    lookup: z.lazy(() => nodeSchema),
    matchAttr: z.number().int().min(1),
    upperAttr: z.number().int().min(1).optional(),
    returnAttr: z.number().int().min(1),
    scope: z.enum(['all', 'project', 'folder']).optional(),
  })
  .strict();

/** Внутренняя рекурсивная схема узла. Наружу отдаётся `formulaNodeSchema`
 *  с дешёвым предварительным потолком глубины: zod-рекурсия без него падает
 *  `RangeError` на depth-bomb ещё до проверки лимитов (DoS). */
const nodeSchema: z.ZodType<FormulaNode> = z.lazy(() =>
  z.union([
    literalSchema,
    fieldRefSchema,
    systemFieldSchema,
    operationSchema,
    callSchema,
    aggregateSchema,
    registryLookupSchema,
  ]),
);

/** Потолок сырой вложенности до рекурсивного парса: с большим запасом к
 *  `FORMULA_LIMITS.depth` (12) — отсекает только depth-bomb. Ширина дерева
 *  стек не рвёт, её ограничивает `checkFormulaShape` точным кодом `nodes`. */
const RAW_DEPTH_LIMIT = 64;

/** Итеративный обход сырого значения: рекурсия здесь сама была бы уязвима. */
function exceedsRawLimits(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const stack: { value: unknown; depth: number }[] = [{ value, depth: 1 }];
  while (stack.length > 0) {
    const item = stack.pop()!;
    if (item.depth > RAW_DEPTH_LIMIT) return true;
    const current = item.value;
    if (Array.isArray(current)) {
      for (const entry of current) stack.push({ value: entry, depth: item.depth + 1 });
      continue;
    }
    if (typeof current === 'object' && current !== null) {
      for (const entry of Object.values(current)) {
        stack.push({ value: entry, depth: item.depth + 1 });
      }
    }
  }
  return false;
}

/** Рекурсивная схема узла: глубина и размер проверяются `checkFormulaShape`
 *  (zod не умеет считать глубину без рекурсивного refine), но сырой потолок
 *  срабатывает ДО рекурсии — depth-bomb даёт `ast_invalid`, а не 500. */
export const formulaNodeSchema = z.preprocess(
  (value) => (exceedsRawLimits(value) ? null : value),
  nodeSchema,
) as unknown as z.ZodType<FormulaNode>;
