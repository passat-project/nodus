import {
  actorTokenKey,
  companyDayRangeToUtc,
  ErrorCode,
  isActorToken,
  resolveRelativeDateRange,
  type BetweenValue,
  type FilterRule,
  type MoneyValue,
  type RelativeDateValue,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { escapeLikePattern } from '../database/like-pattern.js';
import { DomainException } from '../errors/domain-exception.js';
import type { ResolvedActorResult } from '../ports/filter-actor-resolver.port.js';
import { companyTimeZone } from '../time/company-time.js';
import { ancestorFieldSql, ancestorFilledSql } from './list-ancestor-sql.js';
import type { ListIndicatorDef } from './list-ext-sql.js';
import { indicatorFilledSql } from './list-indicator-sql.js';

/** SQL-константа истины для допустимых/вырожденных условий. */
export const SQL_TRUE = Prisma.sql`true`;
/** SQL-константа лжи для заведомо пустых списков. */
export const SQL_FALSE = Prisma.sql`false`;
/** Регулярное выражение проверки числовой строки в JSONB. */
const NUMERIC_TEXT = '^-?[0-9]+(\\.[0-9]+)?([eE][+-]?[0-9]+)?$';
/** Регулярное выражение пустых прочерков-маркеров. */
const DASH_MARKER = '^[\\s\u2010-\u2015\u2212-]+$';

/** Выбрасывает ошибку валидации поля или оператора фильтра (422). */
export function invalidFilterField(field: string, reason: string): never {
  throw new DomainException(
    ErrorCode.LIST_FIELD_INVALID,
    'Filter field is not applicable',
    { field, reason },
    422,
  );
}

/** Безопасное приведение текстового значения JSONB к numeric. */
function numericGuard(text: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(CASE WHEN ${text} ~ ${NUMERIC_TEXT} THEN ${text}::numeric ELSE NULL END)`;
}

/** Безопасное извлечение числовой суммы `amount` из JSONB-объекта денег через CASE WHEN
 *  (PostgreSQL не гарантирует short-circuit в AND при переупорядочивании планировщиком). */
function moneyAmountGuard(v: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(CASE WHEN jsonb_typeof(${v}) = 'object' AND (${v} ->> 'amount') ~ ${NUMERIC_TEXT} THEN (${v} ->> 'amount')::numeric ELSE NULL END)`;
}

/** Тайпгард значения денег `{ amount, currencyId }`. */
function isMoney(value: unknown): value is MoneyValue {
  return (
    typeof value === 'object' &&
    value !== null &&
    'amount' in value &&
    'currencyId' in value &&
    typeof (value as MoneyValue).amount === 'number' &&
    typeof (value as MoneyValue).currencyId === 'string'
  );
}

/** SQL-предикат заполненности кастомного атрибута `cf.<uuid>`. */
export function cfFilledSql(cfColumn: Prisma.Sql, fieldId: string): Prisma.Sql {
  const v = Prisma.sql`(${cfColumn} -> ${fieldId})`;
  return Prisma.sql`(CASE jsonb_typeof(${v})
    WHEN 'string' THEN (btrim(${v} #>> '{}') <> '' AND (${v} #>> '{}') !~ ${DASH_MARKER})
    WHEN 'number' THEN true
    WHEN 'boolean' THEN true
    WHEN 'array' THEN jsonb_array_length(${v}) > 0
    WHEN 'object' THEN true
    ELSE false
  END)`;
}

/** Разворачивает строку или `ActorToken` (или их массив) в плоский массив ID для полей пользователей/отделов. */
export function expandDynamicIds(
  value: unknown,
  resolvedActors: ResolvedActorResult,
  useDepartments: boolean,
): string[] {
  const items = Array.isArray(value) ? value : [value];
  const out = new Set<string>();
  const map = useDepartments ? resolvedActors.deptIdsByToken : resolvedActors.userIdsByToken;
  for (const el of items) {
    if (typeof el === 'string') {
      out.add(el);
    } else if (isActorToken(el)) {
      const ids = map.get(actorTokenKey(el)) ?? [];
      for (const id of ids) out.add(id);
    }
  }
  return [...out];
}

/** SQL для `ancestor.<kindId>` по операторам `eq`/`ne`/`in`/`not_in`/`empty`/`not_empty`. */
export function ancestorRuleSql(
  ancestorCol: Prisma.Sql,
  kindId: string,
  rule: FilterRule,
): Prisma.Sql {
  const filled = ancestorFilledSql(ancestorCol, kindId);
  const expr = ancestorFieldSql(ancestorCol, kindId).expr;
  switch (rule.op) {
    case 'empty':
      return Prisma.sql`(NOT ${filled})`;
    case 'not_empty':
      return filled;
    case 'eq':
    case 'ne': {
      if (typeof rule.value !== 'string') invalidFilterField(rule.field, 'value_type_mismatch');
      const eq = Prisma.sql`(${expr} = ${rule.value}::text)`;
      return rule.op === 'eq' ? eq : Prisma.sql`(NOT (${filled} AND ${eq}))`;
    }
    case 'in':
    case 'not_in': {
      const ids = Array.isArray(rule.value)
        ? rule.value.filter((x): x is string => typeof x === 'string')
        : [];
      if (ids.length === 0) return rule.op === 'in' ? SQL_FALSE : SQL_TRUE;
      const hit = Prisma.sql`(${expr} = ANY(${ids}::text[]))`;
      return rule.op === 'in' ? hit : Prisma.sql`(NOT (${filled} AND ${hit}))`;
    }
    default:
      invalidFilterField(rule.field, 'op_not_supported');
  }
}

/** SQL для показателя папки `ind.<uuid>` (число, деньги, текст, дата, булево). */
export function indicatorRuleSql(
  indCol: Prisma.Sql,
  def: ListIndicatorDef,
  rule: FilterRule,
  now: Date,
): Prisma.Sql {
  const filled = indicatorFilledSql(indCol, def.id);
  const v = Prisma.sql`(${indCol} -> ${def.id} -> 'v')`;
  const raw = Prisma.sql`(${v} #>> '{}')`;
  if (rule.op === 'empty') return Prisma.sql`(NOT ${filled})`;
  if (rule.op === 'not_empty') return filled;
  if (rule.op === 'date_relative') {
    const range = resolveRelativeDateRange(rule.value as RelativeDateValue, now, companyTimeZone());
    return Prisma.sql`(${filled} AND ${raw} >= ${range.fromUtc.toISOString()}::text AND ${raw} < ${range.toUtc.toISOString()}::text)`;
  }
  if (rule.op === 'between') {
    const b = rule.value as BetweenValue;
    return betweenJsonSql(
      v,
      raw,
      filled,
      def.valueKind === 'money',
      def.valueKind === 'numeric',
      def.valueKind === 'datetime',
      b,
      rule.field,
    );
  }
  if (rule.op === 'contains' || rule.op === 'not_contains') {
    if (typeof rule.value !== 'string') invalidFilterField(rule.field, 'value_type_mismatch');
    const hit = Prisma.sql`${raw} ILIKE ${`%${escapeLikePattern(rule.value)}%`}`;
    return rule.op === 'contains' ? hit : Prisma.sql`(NOT ${filled} OR NOT ${hit})`;
  }
  if (rule.op === 'eq' || rule.op === 'ne') {
    const eq = scalarJsonEqSql(v, raw, def.valueKind, rule.value, rule.field);
    return rule.op === 'eq' ? eq : Prisma.sql`(NOT (${filled} AND ${eq}))`;
  }
  if (rule.op === 'gt' || rule.op === 'gte' || rule.op === 'lt' || rule.op === 'lte') {
    return compareJsonSql(
      v,
      raw,
      def.valueKind === 'money',
      def.valueKind === 'numeric',
      rule.op,
      rule.value,
      rule.field,
    );
  }
  invalidFilterField(rule.field, 'op_not_supported');
}

/** SQL сравнения равенства для скалярных значений в JSONB. */
export function scalarJsonEqSql(
  v: Prisma.Sql,
  raw: Prisma.Sql,
  kind: string,
  value: unknown,
  field: string,
): Prisma.Sql {
  if (kind === 'money') {
    if (isMoney(value)) {
      return Prisma.sql`(${moneyAmountGuard(v)} = ${value.amount}::numeric AND (${v} ->> 'currencyId') = ${value.currencyId}::text)`;
    }
    // Числовой фильтр из UI (`cf.<money>` / `ind.<money>`) сравнивает по `amount` без привязки к валюте (#1919).
    if (typeof value === 'number' && Number.isFinite(value)) {
      return Prisma.sql`(${moneyAmountGuard(v)} = ${value}::numeric)`;
    }
    invalidFilterField(field, 'value_type_mismatch');
  }
  if (kind === 'numeric') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      invalidFilterField(field, 'value_type_mismatch');
    }
    return Prisma.sql`(${numericGuard(raw)} = ${value}::numeric)`;
  }
  if (typeof value === 'boolean') return Prisma.sql`(${raw} = ${String(value)}::text)`;
  if (typeof value !== 'string') invalidFilterField(field, 'value_type_mismatch');
  return Prisma.sql`(${raw} = ${value}::text)`;
}

/** SQL операторов упорядоченного сравнения (`gt`/`gte`/`lt`/`lte`) по JSONB-значению. */
export function compareJsonSql(
  v: Prisma.Sql,
  raw: Prisma.Sql,
  isMoneyField: boolean,
  isNumeric: boolean,
  op: 'gt' | 'gte' | 'lt' | 'lte',
  value: unknown,
  field: string,
): Prisma.Sql {
  const sqlOp = op === 'gt' ? '>' : op === 'gte' ? '>=' : op === 'lt' ? '<' : '<=';
  if (isMoneyField) {
    if (isMoney(value)) {
      return Prisma.sql`((${v} ->> 'currencyId') = ${value.currencyId}::text AND ${moneyAmountGuard(v)} ${Prisma.raw(sqlOp)} ${value.amount}::numeric)`;
    }
    // Числовое сравнение суммы `amount` из UI фильтра (включая `between` → `gte`/`lte`, #1919).
    if (typeof value === 'number' && Number.isFinite(value)) {
      return Prisma.sql`(${moneyAmountGuard(v)} ${Prisma.raw(sqlOp)} ${value}::numeric)`;
    }
    invalidFilterField(field, 'value_type_mismatch');
  }
  if (isNumeric) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      invalidFilterField(field, 'value_type_mismatch');
    }
    return Prisma.sql`(${numericGuard(raw)} ${Prisma.raw(sqlOp)} ${value}::numeric)`;
  }
  if (typeof value !== 'string') invalidFilterField(field, 'value_type_mismatch');
  return Prisma.sql`(${raw} ${Prisma.raw(sqlOp)} ${value}::text)`;
}

/** SQL диапазонного условия `between` по JSONB-значению. */
export function betweenJsonSql(
  v: Prisma.Sql,
  raw: Prisma.Sql,
  filled: Prisma.Sql,
  isMoneyField: boolean,
  isNumeric: boolean,
  isDatetime: boolean,
  b: BetweenValue,
  field: string,
): Prisma.Sql {
  const parts: Prisma.Sql[] = [filled];
  if (isDatetime) {
    const tz = companyTimeZone();
    if (typeof b.from === 'string') {
      const fromIso = /^\d{4}-\d{2}-\d{2}$/.test(b.from)
        ? companyDayRangeToUtc(b.from, b.from, tz).fromUtc.toISOString()
        : b.from;
      parts.push(Prisma.sql`${raw} >= ${fromIso}::text`);
    }
    if (typeof b.to === 'string') {
      if (/^\d{4}-\d{2}-\d{2}$/.test(b.to)) {
        const toIso = companyDayRangeToUtc(b.to, b.to, tz).toUtc.toISOString();
        parts.push(Prisma.sql`${raw} < ${toIso}::text`);
      } else {
        parts.push(Prisma.sql`${raw} <= ${b.to}::text`);
      }
    }
    return Prisma.sql`(${Prisma.join(parts, ' AND ')})`;
  }
  if (b.from !== undefined) {
    parts.push(compareJsonSql(v, raw, isMoneyField, isNumeric, 'gte', b.from, field));
  }
  if (b.to !== undefined) {
    parts.push(compareJsonSql(v, raw, isMoneyField, isNumeric, 'lte', b.to, field));
  }
  return Prisma.sql`(${Prisma.join(parts, ' AND ')})`;
}
