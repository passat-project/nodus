import {
  actorTokenKey,
  ancestorKindIdOfKey,
  companyDayRangeToUtc,
  customFieldIdOfKey,
  ErrorCode,
  indicatorIdOfKey,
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
import { companyTimeZone } from '../time/company-time.js';
import type { ResolvedActorResult } from '../ports/filter-actor-resolver.port.js';
import { ancestorFieldSql, ancestorFilledSql } from './list-ancestor-sql.js';
import type { ListCfDef, ListIndicatorDef } from './list-ext-sql.js';
import { indicatorFilledSql } from './list-indicator-sql.js';

/**
 * SQL-перевод правил `FilterRule` по кастомным атрибутам (`cf.<uuid>`), показателям
 * папок (`ind.<uuid>`) и предкам (`ancestor.<kindId>`) (#1319).
 * Все значения строго параметризованы; для `eq`/`in` по JSONB используется `@>` (GIN).
 */

const TRUE = Prisma.sql`true`;
const FALSE = Prisma.sql`false`;
const NUMERIC_TEXT = '^-?[0-9]+(\\.[0-9]+)?([eE][+-]?[0-9]+)?$';
const DASH_MARKER = '^[\\s\u2010-\u2015\u2212-]+$';

export interface CfFilterSqlContext {
  cfColumn?: Prisma.Sql;
  defs?: ReadonlyMap<string, ListCfDef>;
  indicatorColumn?: Prisma.Sql;
  indicatorDefs?: ReadonlyMap<string, ListIndicatorDef>;
  ancestorColumn?: Prisma.Sql;
  ancestorKindIds?: ReadonlySet<string>;
}

function invalid(field: string, reason: string): never {
  throw new DomainException(
    ErrorCode.LIST_FIELD_INVALID,
    'Filter field is not applicable',
    { field, reason },
    422,
  );
}

function numericGuard(text: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(CASE WHEN ${text} ~ ${NUMERIC_TEXT} THEN ${text}::numeric ELSE NULL END)`;
}

function isMoneyGuard(v: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(jsonb_typeof(${v}) = 'object' AND (${v} ->> 'amount') ~ ${NUMERIC_TEXT})`;
}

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

function cfFilledSql(cfColumn: Prisma.Sql, fieldId: string): Prisma.Sql {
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
function expandIds(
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

/** Определяет, относится ли ключ к `cf.*`, `ind.*` или `ancestor.*`, и строит SQL-условие. */
export function dynamicFieldRuleSql(
  rule: FilterRule,
  ctx: CfFilterSqlContext,
  resolvedActors: ResolvedActorResult,
  now: Date,
  tolerateUnknown: boolean,
): Prisma.Sql | null {
  const ancKind = ancestorKindIdOfKey(rule.field);
  if (ancKind !== null) {
    if (!ctx.ancestorColumn || !ctx.ancestorKindIds?.has(ancKind)) {
      if (tolerateUnknown) return TRUE;
      invalid(rule.field, 'unknown_ancestor');
    }
    return ancestorRuleSql(ctx.ancestorColumn, ancKind, rule);
  }

  const indId = indicatorIdOfKey(rule.field);
  if (indId !== null) {
    const indDef = ctx.indicatorDefs?.get(indId);
    if (!ctx.indicatorColumn || !indDef) {
      if (tolerateUnknown) return TRUE;
      invalid(rule.field, 'unknown_indicator');
    }
    return indicatorRuleSql(ctx.indicatorColumn, indDef, rule, now);
  }

  const fieldId = customFieldIdOfKey(rule.field);
  if (fieldId === null) return null;

  const def = ctx.defs?.get(fieldId);
  if (!ctx.cfColumn || !def) {
    if (tolerateUnknown) return TRUE;
    invalid(rule.field, 'unknown_custom_field');
  }

  return customFieldRuleSql(ctx.cfColumn, def, rule, resolvedActors, now);
}

/** SQL для `ancestor.<kindId>` по операторам `eq`/`ne`/`in`/`not_in`/`empty`/`not_empty`. */
function ancestorRuleSql(ancestorCol: Prisma.Sql, kindId: string, rule: FilterRule): Prisma.Sql {
  const filled = ancestorFilledSql(ancestorCol, kindId);
  const expr = ancestorFieldSql(ancestorCol, kindId).expr;
  switch (rule.op) {
    case 'empty':
      return Prisma.sql`(NOT ${filled})`;
    case 'not_empty':
      return filled;
    case 'eq':
    case 'ne': {
      if (typeof rule.value !== 'string') invalid(rule.field, 'value_type_mismatch');
      const eq = Prisma.sql`(${expr} = ${rule.value}::text)`;
      return rule.op === 'eq' ? eq : Prisma.sql`(NOT (${filled} AND ${eq}))`;
    }
    case 'in':
    case 'not_in': {
      const ids = Array.isArray(rule.value)
        ? rule.value.filter((x): x is string => typeof x === 'string')
        : [];
      if (ids.length === 0) return rule.op === 'in' ? FALSE : TRUE;
      const hit = Prisma.sql`(${expr} = ANY(${ids}::text[]))`;
      return rule.op === 'in' ? hit : Prisma.sql`(NOT (${filled} AND ${hit}))`;
    }
    default:
      invalid(rule.field, 'op_not_supported');
  }
}

/** SQL для показателя папки `ind.<uuid>` (число, деньги, текст, дата, булево). */
function indicatorRuleSql(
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
    if (typeof rule.value !== 'string') invalid(rule.field, 'value_type_mismatch');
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
  invalid(rule.field, 'op_not_supported');
}

/** SQL для кастомного атрибута `cf.<uuid>` всех типов (вкл. 5 ссылочных и пользователей/отделы). */
function customFieldRuleSql(
  cfCol: Prisma.Sql,
  def: ListCfDef,
  rule: FilterRule,
  resolvedActors: ResolvedActorResult,
  now: Date,
): Prisma.Sql {
  const filled = cfFilledSql(cfCol, def.id);
  const v = Prisma.sql`(${cfCol} -> ${def.id})`;
  const raw = Prisma.sql`(${v} #>> '{}')`;
  const tz = companyTimeZone();

  if (rule.op === 'empty') return Prisma.sql`(NOT ${filled})`;
  if (rule.op === 'not_empty') return filled;

  const isMulti = def.type === 'multienum' || def.type === 'users';
  const isActorField = def.type === 'user' || def.type === 'users';
  const isDeptField = def.type === 'department';
  const isNumeric = def.type === 'number' || def.type === 'duration';
  const isMoneyField = def.type === 'money';
  const isDate = def.type === 'date';
  const isDatetime = def.type === 'datetime';

  if (rule.op === 'date_relative') {
    if (!isDate && !isDatetime) invalid(rule.field, 'op_not_supported');
    const r = resolveRelativeDateRange(rule.value as RelativeDateValue, now, tz);
    if (isDate) {
      return Prisma.sql`(${filled} AND ${raw} >= ${r.fromDay}::text AND ${raw} <= ${r.toDay}::text)`;
    }
    return Prisma.sql`(${filled} AND ${raw} >= ${r.fromUtc.toISOString()}::text AND ${raw} < ${r.toUtc.toISOString()}::text)`;
  }

  if (rule.op === 'between') {
    return betweenJsonSql(
      v,
      raw,
      filled,
      isMoneyField,
      isNumeric,
      isDatetime,
      rule.value as BetweenValue,
      rule.field,
    );
  }

  if (rule.op === 'contains' || rule.op === 'not_contains') {
    if (typeof rule.value !== 'string') invalid(rule.field, 'value_type_mismatch');
    const hit = Prisma.sql`${raw} ILIKE ${`%${escapeLikePattern(rule.value)}%`}`;
    return rule.op === 'contains' ? hit : Prisma.sql`(NOT ${filled} OR NOT ${hit})`;
  }

  if (rule.op === 'in' || rule.op === 'not_in') {
    const ids =
      isActorField || isDeptField
        ? expandIds(rule.value, resolvedActors, isDeptField)
        : Array.isArray(rule.value)
          ? rule.value.filter((x): x is string => typeof x === 'string')
          : [];
    if (ids.length === 0) return rule.op === 'in' ? FALSE : TRUE;
    const hit = isMulti
      ? Prisma.sql`(${filled} AND jsonb_typeof(${v}) = 'array' AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(${v}) AS elem WHERE elem = ANY(${ids}::text[])))`
      : Prisma.sql`(${Prisma.join(
          ids.map((id) => Prisma.sql`${cfCol} @> ${JSON.stringify({ [def.id]: id })}::jsonb`),
          ' OR ',
        )})`;
    return rule.op === 'in' ? hit : Prisma.sql`(NOT (${filled} AND ${hit}))`;
  }

  if (rule.op === 'eq' || rule.op === 'ne') {
    if (isActorField || isDeptField) {
      const ids = expandIds(rule.value, resolvedActors, isDeptField);
      if (ids.length === 0) return rule.op === 'eq' ? FALSE : TRUE;
      const hit = isMulti
        ? Prisma.sql`(${filled} AND jsonb_typeof(${v}) = 'array' AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(${v}) AS elem WHERE elem = ANY(${ids}::text[])))`
        : Prisma.sql`(${Prisma.join(
            ids.map((id) => Prisma.sql`${cfCol} @> ${JSON.stringify({ [def.id]: id })}::jsonb`),
            ' OR ',
          )})`;
      return rule.op === 'eq' ? hit : Prisma.sql`(NOT (${filled} AND ${hit}))`;
    }
    if (isDatetime && typeof rule.value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rule.value)) {
      const r = companyDayRangeToUtc(rule.value, rule.value, tz);
      const hit = Prisma.sql`(${filled} AND ${raw} >= ${r.fromUtc.toISOString()}::text AND ${raw} < ${r.toUtc.toISOString()}::text)`;
      return rule.op === 'eq' ? hit : Prisma.sql`(NOT ${hit})`;
    }
    if (def.type === 'bool') {
      if (typeof rule.value !== 'boolean') invalid(rule.field, 'value_type_mismatch');
      const eq = Prisma.sql`${cfCol} @> ${JSON.stringify({ [def.id]: rule.value })}::jsonb`;
      return rule.op === 'eq' ? eq : Prisma.sql`(NOT (${filled} AND ${eq}))`;
    }
    if (!isNumeric && !isMoneyField && typeof rule.value === 'string') {
      const eq =
        rule.op === 'eq'
          ? Prisma.sql`${cfCol} @> ${JSON.stringify({ [def.id]: rule.value })}::jsonb`
          : Prisma.sql`${raw} = ${rule.value}::text`;
      return rule.op === 'eq' ? eq : Prisma.sql`(NOT (${filled} AND ${eq}))`;
    }
    const eq = scalarJsonEqSql(
      v,
      raw,
      isMoneyField ? 'money' : isNumeric ? 'numeric' : 'text',
      rule.value,
      rule.field,
    );
    return rule.op === 'eq' ? eq : Prisma.sql`(NOT (${filled} AND ${eq}))`;
  }

  return compareJsonSql(v, raw, isMoneyField, isNumeric, rule.op, rule.value, rule.field);
}

function scalarJsonEqSql(
  v: Prisma.Sql,
  raw: Prisma.Sql,
  kind: string,
  value: unknown,
  field: string,
): Prisma.Sql {
  if (kind === 'money') {
    if (!isMoney(value)) invalid(field, 'value_type_mismatch');
    return Prisma.sql`(${isMoneyGuard(v)} AND ((${v} ->> 'amount')::numeric) = ${value.amount}::numeric AND (${v} ->> 'currencyId') = ${value.currencyId}::text)`;
  }
  if (kind === 'numeric') {
    if (typeof value !== 'number') invalid(field, 'value_type_mismatch');
    return Prisma.sql`(${numericGuard(raw)} = ${value}::numeric)`;
  }
  if (typeof value === 'boolean') return Prisma.sql`(${raw} = ${String(value)}::text)`;
  if (typeof value !== 'string') invalid(field, 'value_type_mismatch');
  return Prisma.sql`(${raw} = ${value}::text)`;
}

function compareJsonSql(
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
    if (!isMoney(value)) invalid(field, 'value_type_mismatch');
    return Prisma.sql`(${isMoneyGuard(v)} AND (${v} ->> 'currencyId') = ${value.currencyId}::text AND ((${v} ->> 'amount')::numeric) ${Prisma.raw(sqlOp)} ${value.amount}::numeric)`;
  }
  if (isNumeric) {
    if (typeof value !== 'number') invalid(field, 'value_type_mismatch');
    return Prisma.sql`(${numericGuard(raw)} ${Prisma.raw(sqlOp)} ${value}::numeric)`;
  }
  if (typeof value !== 'string') invalid(field, 'value_type_mismatch');
  return Prisma.sql`(${raw} ${Prisma.raw(sqlOp)} ${value}::text)`;
}

function betweenJsonSql(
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
