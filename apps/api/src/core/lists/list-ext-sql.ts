/* eslint-disable nodus-internal/max-lines-warn -- один перевод #435: предикаты, сортировка, курсор, итоги и группировка — единый словарь типов/кастов, разрезание по файлам разносило бы карту типов атрибутов */
import { ErrorCode } from '@nodus/contracts';
import type {
  ConditionPredicate,
  CustomFieldDefinition,
  CustomFieldValue,
  ListEntity,
  ListField,
  ListSort,
  ListSystemField,
  ListTotal,
  MoneyValue,
} from '@nodus/contracts';
import {
  ancestorKindIdOfKey,
  customFieldIdOfKey,
  indicatorIdOfKey,
  LIST_SYSTEM_FIELDS_BY_ENTITY,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { escapeLikePattern } from '../database/like-pattern.js';
import { DomainException } from '../errors/domain-exception.js';
import { companyTimeZone } from '../time/company-time.js';
import { ancestorFieldSql, ancestorFilledSql, ancestorPredicateSql } from './list-ancestor-sql.js';
import {
  indicatorFieldSql,
  indicatorFilledSql,
  indicatorPredicateSql,
  type ListIndicatorDef,
} from './list-indicator-sql.js';
import {
  buildStageFlagIndex,
  type CatalogStageFlag,
  type StageFlagIndex,
} from './stage-flag-index.js';

export { buildStageFlagIndex, type CatalogStageFlag, type StageFlagIndex };
export type { ListIndicatorDef };

/**
 * SQL-перевод расширения списков (#435): предикаты общей выборки #635,
 * сортировка/группировка/итоги по системным полям и атрибутам `cf.<uuid>`
 * (JSONB) — чистые билдеры Prisma.Sql, без I/O. Ключевое ограничение Prisma
 * (research 27.11): orderBy/фильтры по JSONB-путям не поддерживаются — сырой
 * SQL с кастом по типу атрибута единственный путь; NULLS LAST + id tie-break
 * держат порядок детерминированным (I7), курсор — keyset по кортежу
 * (значения сортировок, id).
 *
 * Семантика значений — как у вычисления #635 (condition-logic.ts): пустое
 * значение не является значением, несовместимое хранимое — «не задано»,
 * даты/счётчики сравниваются лексикографически (ISO 8601 упорядочен),
 * деньги — по сумме той же валюты. Числовые касты защищены регулярным
 * предикатом: мусорное значение в JSONB даёт NULL, а не 500-ю.
 */

/** Определение атрибута для перевода (типа и id достаточно). */
export type ListCfDef = Pick<CustomFieldDefinition, 'id' | 'type' | 'settings'>;

/** Выражение поля списка для ORDER BY/сравнений: SQL + каст параметра
 * (значение курсора/фильтра приводится к типу выражения). */
export interface FieldSql {
  expr: Prisma.Sql;
  cast: 'text' | 'numeric' | 'timestamptz' | 'uuid';
}

/** Колонки системных предикатов сущности (у папок их нет — предикаты ложны). */
export interface SystemPredicateColumns {
  typeId?: Prisma.Sql;
  stageId?: Prisma.Sql;
  systemState?: Prisma.Sql;
}

/** Контекст перевода для одной сущности списка. */
export interface ListSqlContext {
  entity: ListEntity;
  defs: ReadonlyMap<string, ListCfDef>;
  /** SQL системных полей из LIST_SYSTEM_FIELDS_BY_ENTITY[entity]. */
  systemExpr: Readonly<Partial<Record<ListSystemField, FieldSql>>>;
  /** JSONB-колонка атрибутов (алиас таблицы внутри). */
  cfColumn: Prisma.Sql;
  /** JSONB-колонка материализованных показателей папки (`n.indicator_values`, #865). */
  indicatorColumn?: Prisma.Sql;
  /** Описания показателей папки, доступных смотрящему (`ind.<uuid>` → тип SQL-каста). */
  indicatorDefs?: ReadonlyMap<string, ListIndicatorDef>;
  /** JSONB-карта ближайших родительских папок по типам (`t.ancestor_map`, #469). */
  ancestorColumn?: Prisma.Sql;
  /** Множество допустимых id видов папок для `ancestor.<kindId>` (#469). */
  ancestorKindIds?: ReadonlySet<string>;
  /** id строки — детерминированный tie-break и хвост курсора. */
  idExpr: Prisma.Sql;
  systemPredicates: SystemPredicateColumns;
}

const FALSE = Prisma.sql`false`;
const TRUE_SQL = Prisma.sql`true`;

function invalid(field: ListField, reason: string): never {
  throw new DomainException(
    ErrorCode.LIST_FIELD_INVALID,
    'List field is not applicable',
    { field, reason },
    422,
  );
}

/** Поле существует и применимо к сущности (системное из карты, атрибут из
 * реестра). 422 — опечатка, системное поле чужой сущности, удалённый
 * атрибут: прямой запрос с таким полем отвергается (сохранённая настройка
 * с удалённым атрибутом — фильтр такого поля клиент помечает «удалён» и не
 * шлёт, колонки терпимы к пустым значениям). */
export function assertListField(field: ListField, ctx: ListSqlContext): void {
  const ancKindId = ancestorKindIdOfKey(field);
  if (ancKindId !== null) {
    if (ctx.entity !== 'folder' || !ctx.ancestorColumn || !ctx.ancestorKindIds?.has(ancKindId)) {
      invalid(field, 'unknown_ancestor_kind');
    }
    return;
  }
  const indId = indicatorIdOfKey(field);
  if (indId !== null) {
    if (!ctx.indicatorColumn || !ctx.indicatorDefs?.has(indId)) invalid(field, 'unknown_indicator');
    return;
  }
  const cfId = customFieldIdOfKey(field);
  if (cfId === null) {
    if (!(LIST_SYSTEM_FIELDS_BY_ENTITY[ctx.entity] as readonly string[]).includes(field)) {
      invalid(field, 'system_field_of_other_entity');
    }
    return;
  }
  if (!ctx.defs.has(cfId)) invalid(field, 'unknown_field');
}

/** Число в тексте JSONB (безопасный каст: мусорное значение — NULL, не 500). */
const NUMERIC_TEXT = '^-?[0-9]+(\\.[0-9]+)?([eE][+-]?[0-9]+)?$';

/** ISO-момент в тексте JSONB (безопасный каст к timestamptz: мусор — NULL, не 500). */
const ISO_DATETIME_TEXT =
  '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,6})?(Z|[+-]\\d{2}:?\\d{2})$';

/** Легаси-пустота из дефисов (isDashOnlyMarker #632) — SQL-эквивалент. */
const DASH_MARKER = '^[\\s\u2010-\u2015\u2212-]+$';

function numericGuard(text: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(CASE WHEN ${text} ~ ${NUMERIC_TEXT} THEN ${text}::numeric ELSE NULL END)`;
}

function isMoneyGuard(v: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(jsonb_typeof(${v}) = 'object' AND (${v} ->> 'amount') ~ ${NUMERIC_TEXT})`;
}

/** Выражение значения атрибута по типу: числа/деньги/длительности — numeric
 * (сортировка текстом давала бы «1, 11, 2»), остальное — текст (даты ISO
 * упорядочены лексикографически, как в вычислении #635). */
function cfFieldSql(def: ListCfDef, ctx: ListSqlContext): FieldSql {
  const v = Prisma.sql`(${ctx.cfColumn} -> ${def.id})`;
  const text = Prisma.sql`(${v} #>> '{}')`;
  switch (def.type) {
    case 'number':
    case 'duration':
      return { expr: numericGuard(text), cast: 'numeric' };
    case 'money':
      // Деньги сортируются/сравниваются по сумме; валюта — только в eq/ne.
      return {
        expr: Prisma.sql`(CASE WHEN ${isMoneyGuard(v)} THEN ((${v} ->> 'amount')::numeric) ELSE NULL END)`,
        cast: 'numeric',
      };
    default:
      return { expr: text, cast: 'text' };
  }
}

/** Выражение поля (системное или атрибут) — после assertListField. */
export function fieldSql(field: ListField, ctx: ListSqlContext): FieldSql {
  const ancKindId = ancestorKindIdOfKey(field);
  if (ancKindId !== null) {
    if (!ctx.ancestorColumn || !ctx.ancestorKindIds?.has(ancKindId)) {
      invalid(field, 'unknown_ancestor_kind');
    }
    return ancestorFieldSql(ctx.ancestorColumn, ancKindId);
  }
  const indId = indicatorIdOfKey(field);
  if (indId !== null) {
    const def = ctx.indicatorDefs?.get(indId);
    if (!ctx.indicatorColumn || !def) invalid(field, 'unknown_indicator');
    return indicatorFieldSql(ctx.indicatorColumn, def);
  }
  const cfId = customFieldIdOfKey(field);
  if (cfId === null) {
    const expr = ctx.systemExpr[field as ListSystemField];
    if (!expr) invalid(field, 'system_field_of_other_entity');
    return expr;
  }
  const def = ctx.defs.get(cfId);
  if (!def) invalid(field, 'unknown_field');
  return cfFieldSql(def, ctx);
}

/** «Заполнено» (#635): пустая строка/дефис-маркер/пустой массив/null — не
 * заполнено; число (в т.ч. 0), `true` и деньги — заполнено. */
function filledSql(fieldId: string, ctx: ListSqlContext): Prisma.Sql {
  const v = Prisma.sql`(${ctx.cfColumn} -> ${fieldId})`;
  return Prisma.sql`(CASE jsonb_typeof(${v})
    WHEN 'string' THEN (btrim(${v} #>> '{}') <> '' AND (${v} #>> '{}') !~ ${DASH_MARKER})
    WHEN 'number' THEN true
    WHEN 'boolean' THEN ${v} = 'true'::jsonb
    WHEN 'array' THEN jsonb_array_length(${v}) > 0
    WHEN 'object' THEN true
    ELSE false
  END)`;
}

function paramCast(value: string | number, cast: FieldSql['cast']): Prisma.Sql {
  switch (cast) {
    case 'numeric':
      return Prisma.sql`${value}::numeric`;
    case 'timestamptz':
      return Prisma.sql`${value}::timestamptz`;
    case 'uuid':
      return Prisma.sql`${value}::uuid`;
    default:
      return Prisma.sql`${value}::text`;
  }
}

/**
 * Форматирует `timestamptz`-выражение для keyset-курсора с сохранением микросекунд
 * (`.US"Z"`): драйвер `pg` усекает `timestamptz` до миллисекунд в JS `Date`, что
 * вызывало дубли при `ASC` и потерю строк при `DESC` (W1-16).
 */
export function timestamptzCursorSql(expr: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`to_char((${expr}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
}

/** SQL-выражение поля для `SELECT ... AS sN` keyset-курсора: `timestamptz` отдаётся с микросекундами. */
export function cursorSelectSql(field: FieldSql): Prisma.Sql {
  if (field.cast === 'timestamptz') {
    return timestamptzCursorSql(field.expr);
  }
  return field.expr;
}

function isMoneyValue(value: CustomFieldValue | null | undefined): value is MoneyValue {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    typeof (value as MoneyValue).amount === 'number' &&
    typeof (value as MoneyValue).currencyId === 'string'
  );
}

/** Предикат `field` по атрибуту — сравнения по типу определения. Отсутствие
 * ключа/несовместимое значение — NULL-семантика SQL даёт те же «ложно для
 * eq/порядка, истинно для ne/not_contains», что толерантное чтение #635. */
function fieldPredicateSql(
  predicate: Extract<ConditionPredicate, { kind: 'field' }>,
  ctx: ListSqlContext,
): Prisma.Sql {
  const ancKindId = ancestorKindIdOfKey(predicate.field);
  if (ancKindId !== null) {
    if (!ctx.ancestorColumn || !ctx.ancestorKindIds?.has(ancKindId)) return FALSE;
    return ancestorPredicateSql(ctx.ancestorColumn, ancKindId, predicate);
  }
  const indId = indicatorIdOfKey(predicate.field);
  if (indId !== null) {
    const indDef = ctx.indicatorDefs?.get(indId);
    if (!ctx.indicatorColumn || !indDef) return FALSE;
    return indicatorPredicateSql(ctx.indicatorColumn, indDef, predicate);
  }
  const fieldId = customFieldIdOfKey(predicate.field);
  if (fieldId === null || !ctx.defs.has(fieldId)) {
    // Удалённый атрибут в сохранённой настройке: предикат ложен — как
    // неопределённое поле в #635; список не ломается (422 отсекает только
    // assertListField на входе запроса).
    return FALSE;
  }
  const def = ctx.defs.get(fieldId)!;
  const filled = filledSql(fieldId, ctx);
  const value = predicate.value ?? null;

  switch (predicate.op) {
    case 'filled':
      return filled;
    case 'not_filled':
      return Prisma.sql`(NOT ${filled})`;
  }

  if (value === null) {
    return predicate.op === 'eq' ? Prisma.sql`(NOT ${filled})` : filled;
  }

  const v = Prisma.sql`(${ctx.cfColumn} -> ${fieldId})`;
  const rawText = Prisma.sql`(${v} #>> '{}')`;

  switch (predicate.op) {
    case 'eq':
    case 'ne': {
      let eq: Prisma.Sql;
      if (def.type === 'money') {
        if (!isMoneyValue(value)) invalid(predicate.field, 'value_type_mismatch');
        eq = Prisma.sql`(${isMoneyGuard(v)} AND ((${v} ->> 'amount')::numeric) = ${value.amount}::numeric AND (${v} ->> 'currencyId') = ${value.currencyId}::text)`;
      } else if (def.type === 'number' || def.type === 'duration') {
        if (typeof value !== 'number') invalid(predicate.field, 'value_type_mismatch');
        eq = Prisma.sql`${numericGuard(rawText)} = ${value}::numeric`;
      } else if (def.type === 'bool') {
        if (value !== true) invalid(predicate.field, 'value_type_mismatch');
        // `@>` задействует GIN-индекс `jsonb_path_ops` на больших таблицах (10k+ строк).
        eq = Prisma.sql`${ctx.cfColumn} @> ${JSON.stringify({ [fieldId]: true })}::jsonb`;
      } else {
        if (typeof value !== 'string') invalid(predicate.field, 'value_type_mismatch');
        // Для `eq` по скалярной строке `@>` использует GIN `jsonb_path_ops`;
        // для `ne` оставляем text-сравнение (отрицание @> всё равно не индексное).
        eq =
          predicate.op === 'eq'
            ? Prisma.sql`${ctx.cfColumn} @> ${JSON.stringify({ [fieldId]: value })}::jsonb`
            : Prisma.sql`${rawText} = ${value}::text`;
      }
      return predicate.op === 'eq' ? eq : Prisma.sql`(NOT (${filled} AND ${eq}))`;
    }
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      const op =
        predicate.op === 'gt'
          ? '>'
          : predicate.op === 'gte'
            ? '>='
            : predicate.op === 'lt'
              ? '<'
              : '<=';
      if (def.type === 'money') {
        if (!isMoneyValue(value)) invalid(predicate.field, 'value_type_mismatch');
        // Деньги сравнимы только в одной валюте (compareValues #635).
        return Prisma.sql`(${isMoneyGuard(v)} AND (${v} ->> 'currencyId') = ${value.currencyId}::text AND ((${v} ->> 'amount')::numeric) ${Prisma.raw(op)} ${value.amount}::numeric)`;
      }
      if (def.type === 'number' || def.type === 'duration') {
        if (typeof value !== 'number') invalid(predicate.field, 'value_type_mismatch');
        return Prisma.sql`${numericGuard(rawText)} ${Prisma.raw(op)} ${value}::numeric`;
      }
      if (typeof value !== 'string') invalid(predicate.field, 'value_type_mismatch');
      return Prisma.sql`${rawText} ${Prisma.raw(op)} ${value}::text`;
    }
    case 'contains':
    case 'not_contains': {
      if (typeof value !== 'string') invalid(predicate.field, 'value_type_mismatch');
      const needle = `%${escapeLikePattern(value)}%`;
      const contains = Prisma.sql`${rawText} ILIKE ${needle}`;
      return predicate.op === 'contains'
        ? contains
        : Prisma.sql`(NOT ${filled} OR NOT ${contains})`;
    }
    case 'in_any': {
      if (
        !Array.isArray(value) ||
        value.length === 0 ||
        value.some((item) => typeof item !== 'string')
      ) {
        invalid(predicate.field, 'value_type_mismatch');
      }
      // PERF-05: оператор `@>` использует GIN-индекс `jsonb_path_ops` на 10k+
      // записей (в отличие от `?|`, не поддерживаемого `jsonb_path_ops`), и
      // одновременно сохраняет толерантное чтение массива и скаляра (Р3).
      const clauses = (value as string[]).map((item) => {
        const asArray = JSON.stringify({ [fieldId]: [item] });
        const asScalar = JSON.stringify({ [fieldId]: item });
        return Prisma.sql`(${ctx.cfColumn} @> ${asArray}::jsonb OR ${ctx.cfColumn} @> ${asScalar}::jsonb)`;
      });
      return Prisma.sql`(${Prisma.join(clauses, ' OR ')})`;
    }
  }
}

/** Предикат общей выборки по самой записи → SQL. Семантика — condition-logic
 * (#635): ссылки на неживые стадии ложны, ошибки нет. */
export function predicateSql(
  predicate: ConditionPredicate,
  ctx: ListSqlContext,
  stages: StageFlagIndex,
): Prisma.Sql {
  switch (predicate.kind) {
    case 'type_is':
      return ctx.systemPredicates.typeId
        ? Prisma.sql`${ctx.systemPredicates.typeId} = ${predicate.typeId}::uuid`
        : FALSE;
    case 'type_in':
      if (!ctx.systemPredicates.typeId || predicate.typeIds.length === 0) return FALSE;
      return Prisma.sql`${ctx.systemPredicates.typeId} IN (${Prisma.join(
        predicate.typeIds.map((id) => Prisma.sql`${id}::uuid`),
        ', ',
      )})`;
    case 'stage_is':
      if (!ctx.systemPredicates.stageId || !stages.liveStageIds.has(predicate.stageId)) {
        return FALSE;
      }
      return Prisma.sql`${ctx.systemPredicates.stageId} = ${predicate.stageId}::uuid`;
    case 'system_state':
      return ctx.systemPredicates.systemState
        ? Prisma.sql`${ctx.systemPredicates.systemState} = ${predicate.state}::text`
        : FALSE;
    case 'outcome': {
      if (!ctx.systemPredicates.stageId) return FALSE;
      const set = stages.outcomeStages.get(predicate.outcome);
      if (!set || set.size === 0) return FALSE;
      return Prisma.sql`${ctx.systemPredicates.stageId} IN (${Prisma.join(
        [...set].map((id) => Prisma.sql`${id}::uuid`),
        ', ',
      )})`;
    }
    case 'result_issued': {
      if (!ctx.systemPredicates.stageId || stages.issuedStageIds.size === 0) return FALSE;
      return Prisma.sql`${ctx.systemPredicates.stageId} IN (${Prisma.join(
        [...stages.issuedStageIds].map((id) => Prisma.sql`${id}::uuid`),
        ', ',
      )})`;
    }
    case 'field':
      return fieldPredicateSql(predicate, ctx);
  }
}

/** Конъюнкция предикатов фильтра (пустой фильтр — TRUE). */
export function filterSql(
  filter: readonly ConditionPredicate[],
  ctx: ListSqlContext,
  stages: StageFlagIndex,
): Prisma.Sql {
  if (filter.length === 0) return TRUE_SQL;
  return Prisma.join(
    filter.map((predicate) => predicateSql(predicate, ctx, stages)),
    ' AND ',
  );
}

/** ORDER BY расширения: поля по направлению, пустые — в конец (NULLS LAST),
 * финальный tie-break по id ASC (детерминированность, I7). */
export function orderSql(sorts: readonly ListSort[], ctx: ListSqlContext): Prisma.Sql {
  const parts = sorts.map((sort) => {
    const field = fieldSql(sort.field, ctx);
    const dir = sort.dir === 'desc' ? 'DESC' : 'ASC';
    return Prisma.sql`${field.expr} ${Prisma.raw(dir)} NULLS LAST`;
  });
  parts.push(Prisma.sql`${ctx.idExpr} ASC`);
  return Prisma.join(parts, ', ');
}

/** Значение курсора ext-списка: значения полей сортировки (string|number|
 * null в порядке полей) + id строки. */
export interface ListExtCursor {
  o: (string | number | null)[];
  id: string;
}

/** Условие keyset «строго после курсора» с NULLS LAST по каждому полю:
 * NULL «больше» любого значения (и в ASC, и в DESC), равные значения
 * переходят к следующему ключу, финальный ключ — id (tie-break ASC). */
export function keysetAfterSql(
  cursor: ListExtCursor,
  sorts: readonly ListSort[],
  ctx: ListSqlContext,
): Prisma.Sql {
  if (cursor.o.length !== sorts.length) {
    throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Invalid cursor');
  }
  if (sorts.length === 0) {
    return Prisma.sql`${ctx.idExpr} > ${cursor.id}::uuid`;
  }
  const keys = sorts.map((sort, index) => ({
    field: fieldSql(sort.field, ctx),
    dir: sort.dir,
    value: cursor.o[index]!,
  }));
  return afterOf(keys, cursor.id, 0, ctx);
}

function afterOf(
  keys: readonly { field: FieldSql; dir: 'asc' | 'desc'; value: string | number | null }[],
  id: string,
  index: number,
  ctx: ListSqlContext,
): Prisma.Sql {
  const { field, dir, value } = keys[index]!;
  const rest =
    index + 1 < keys.length
      ? afterOf(keys, id, index + 1, ctx)
      : Prisma.sql`${ctx.idExpr} > ${id}::uuid`;
  if (value === null) {
    // Курсор в NULL-блоке: дальше — только NULL этого ключа с большим хвостом.
    return Prisma.sql`(${field.expr} IS NULL AND ${rest})`;
  }
  const param = paramCast(value, field.cast);
  const op = Prisma.raw(dir === 'desc' ? '<' : '>');
  return Prisma.sql`(${field.expr} IS NULL OR ${field.expr} ${op} ${param} OR (${field.expr} = ${param} AND ${rest}))`;
}

/** SELECT-фрагменты агрегатов итогов: count — строки, filled — заполненные значения поля,
 *  sum/min/max — по полю (sum только числовые типы атрибутов/показателей). */
export function totalSelectSql(total: ListTotal, ctx: ListSqlContext): Prisma.Sql {
  if (total.fn === 'count') return Prisma.sql`count(*)::int`;
  if (total.fn === 'filled') {
    return Prisma.sql`count(*) FILTER (WHERE ${fieldFilledExprSql(total.field, ctx)})::int`;
  }
  const field = fieldSql(total.field, ctx);
  const numeric = isNumericTotal(total.field, ctx);
  if (total.fn === 'sum') {
    if (!numeric) invalid(total.field, 'sum_of_non_numeric');
    return Prisma.sql`sum(${field.expr})::float8`;
  }
  // Явный allowlist агрегата у SQL-стока (защита на случай внутренних вызовов мимо zod).
  const agg = total.fn === 'max' ? 'max' : 'min';
  if (numeric) {
    return Prisma.sql`${Prisma.raw(agg)}(${field.expr})::float8`;
  }
  // Для `timestamptz` агрегируем как момент времени, а для `uuid`/`text` — приводим аргумент к `::text`,
  // т.к. PostgreSQL не имеет `min(uuid)`/`max(uuid)` (42883, W1-15).
  return field.cast === 'timestamptz'
    ? Prisma.sql`${Prisma.raw(agg)}(${field.expr})::text`
    : Prisma.sql`${Prisma.raw(agg)}((${field.expr})::text)`;
}

/** Предикат «значение поля заполнено» для итога `fn: 'filled'` (#469). */
function fieldFilledExprSql(field: ListField, ctx: ListSqlContext): Prisma.Sql {
  const ancKindId = ancestorKindIdOfKey(field);
  if (ancKindId !== null) {
    if (!ctx.ancestorColumn || !ctx.ancestorKindIds?.has(ancKindId)) {
      invalid(field, 'unknown_ancestor_kind');
    }
    return ancestorFilledSql(ctx.ancestorColumn, ancKindId);
  }
  const indId = indicatorIdOfKey(field);
  if (indId !== null) {
    if (!ctx.indicatorColumn || !ctx.indicatorDefs?.has(indId)) invalid(field, 'unknown_indicator');
    return indicatorFilledSql(ctx.indicatorColumn, indId);
  }
  const cfId = customFieldIdOfKey(field);
  if (cfId !== null) {
    if (!ctx.defs.has(cfId)) invalid(field, 'unknown_field');
    return filledSql(cfId, ctx);
  }
  const sys = fieldSql(field, ctx);
  // Явный `::text` защищает от `btrim(uuid)` на системных UUID-колонках (`kind`, `stage`, `assignee`, #469).
  return sys.cast === 'text'
    ? Prisma.sql`(${sys.expr} IS NOT NULL AND btrim((${sys.expr})::text) <> '')`
    : Prisma.sql`(${sys.expr} IS NOT NULL)`;
}

/** Поле суммируемо: системное числовое (`number`, `assignmentsCount`, `spentMinutes`) или числовой атрибут. */
function isNumericTotal(field: ListField, ctx: ListSqlContext): boolean {
  const indId = indicatorIdOfKey(field);
  if (indId !== null) {
    const indDef = ctx.indicatorDefs?.get(indId);
    return indDef?.valueKind === 'numeric' || indDef?.valueKind === 'money';
  }
  const cfId = customFieldIdOfKey(field);
  if (cfId === null) {
    return field === 'number' || ctx.systemExpr[field as ListSystemField]?.cast === 'numeric';
  }
  const def = ctx.defs.get(cfId);
  return def?.type === 'number' || def?.type === 'duration' || def?.type === 'money';
}

/** Моментное ли поле JSONB: атрибут `cf.<uuid>` или показатель `ind.<uuid>` типа `datetime`. */
function isDatetimeJsonField(field: ListField, ctx: ListSqlContext): boolean {
  const indId = indicatorIdOfKey(field);
  if (indId !== null) return ctx.indicatorDefs?.get(indId)?.valueKind === 'datetime';
  const cfId = customFieldIdOfKey(field);
  return cfId !== null && ctx.defs.get(cfId)?.type === 'datetime';
}

/** Ключ группировки: числа — float8, timestamptz и JSONB-моменты (`cf`/`ind`
 *  типа `datetime`) — день компании в его поясе (#1337), остальное — текст; NULL — «без значения». */
export function groupKeySql(field: ListField, ctx: ListSqlContext): Prisma.Sql {
  const field0 = fieldSql(field, ctx);
  if (isNumericTotal(field, ctx)) return Prisma.sql`(${field0.expr})::float8`;
  if (field0.cast === 'timestamptz') {
    const tz = companyTimeZone();
    return Prisma.sql`to_char((${field0.expr}) AT TIME ZONE ${tz}, 'YYYY-MM-DD')`;
  }
  if (isDatetimeJsonField(field, ctx)) {
    const tz = companyTimeZone();
    return Prisma.sql`CASE WHEN (${field0.expr}) ~ ${ISO_DATETIME_TEXT} THEN to_char(((${field0.expr})::timestamptz) AT TIME ZONE ${tz}, 'YYYY-MM-DD') ELSE NULL END`;
  }
  return Prisma.sql`(${field0.expr})::text`;
}
