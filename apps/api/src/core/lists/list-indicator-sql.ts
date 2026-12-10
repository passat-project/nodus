import {
  ErrorCode,
  type ConditionPredicate,
  type CustomFieldValue,
  type MoneyValue,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { escapeLikePattern } from '../database/like-pattern.js';
import { DomainException } from '../errors/domain-exception.js';
import type { FieldSql } from './list-ext-sql.js';

/**
 * SQL-перевод показателей типа папки (`ind.<uuid>`, #865) поверх
 * материализованной колонки `project_nodes.indicator_values` (JSONB + GIN).
 * Вынесено в отдельный файл, чтобы `list-ext-sql.ts` оставался в лимите I5.
 */

/** Тип SQL-значения показателя папки для фильтрации, сортировки и группировки. */
export type ListIndicatorValueKind = 'text' | 'numeric' | 'boolean' | 'money' | 'datetime';

/** Описание показателя для SQL-генератора списка папок. */
export interface ListIndicatorDef {
  id: string;
  valueKind: ListIndicatorValueKind;
}

const NUMERIC_TEXT = '^-?[0-9]+(\\.[0-9]+)?([eE][+-]?[0-9]+)?$';
const DASH_MARKER = '^[\\s\u2010-\u2015\u2212-]+$';

function numericGuard(text: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(CASE WHEN ${text} ~ ${NUMERIC_TEXT} THEN ${text}::numeric ELSE NULL END)`;
}

function isMoneyGuard(v: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(jsonb_typeof(${v}) = 'object' AND (${v} ->> 'amount') ~ ${NUMERIC_TEXT})`;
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

function invalid(field: string, reason: string): never {
  throw new DomainException(
    ErrorCode.LIST_FIELD_INVALID,
    'List field is not applicable',
    { field, reason },
    422,
  );
}

/** Выражение показателя для ORDER BY / GROUP BY / итогов (читает `-> id -> 'v'`). */
export function indicatorFieldSql(indColumn: Prisma.Sql, def: ListIndicatorDef): FieldSql {
  const v = Prisma.sql`(${indColumn} -> ${def.id} -> 'v')`;
  const text = Prisma.sql`(${v} #>> '{}')`;
  switch (def.valueKind) {
    case 'numeric':
      return { expr: numericGuard(text), cast: 'numeric' };
    case 'money':
      return {
        expr: Prisma.sql`(CASE WHEN ${isMoneyGuard(v)} THEN ((${v} ->> 'amount')::numeric) ELSE NULL END)`,
        cast: 'numeric',
      };
    default:
      return { expr: text, cast: 'text' };
  }
}

/** Заполнено ли значение показателя (`v` не null, не пустая строка). */
export function indicatorFilledSql(indColumn: Prisma.Sql, indicatorId: string): Prisma.Sql {
  const v = Prisma.sql`(${indColumn} -> ${indicatorId} -> 'v')`;
  return Prisma.sql`(CASE jsonb_typeof(${v})
    WHEN 'string' THEN (btrim(${v} #>> '{}') <> '' AND (${v} #>> '{}') !~ ${DASH_MARKER})
    WHEN 'number' THEN true
    WHEN 'boolean' THEN true
    WHEN 'array' THEN jsonb_array_length(${v}) > 0
    WHEN 'object' THEN true
    ELSE false
  END)`;
}

/** Предикат фильтра `field` по показателю `ind.<uuid>` (#865). */
export function indicatorPredicateSql(
  indColumn: Prisma.Sql,
  def: ListIndicatorDef,
  predicate: Extract<ConditionPredicate, { kind: 'field' }>,
): Prisma.Sql {
  const filled = indicatorFilledSql(indColumn, def.id);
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

  const v = Prisma.sql`(${indColumn} -> ${def.id} -> 'v')`;
  const rawText = Prisma.sql`(${v} #>> '{}')`;

  switch (predicate.op) {
    case 'eq':
    case 'ne': {
      let eq: Prisma.Sql;
      if (def.valueKind === 'money') {
        if (!isMoneyValue(value)) invalid(predicate.field, 'value_type_mismatch');
        eq = Prisma.sql`(${isMoneyGuard(v)} AND ((${v} ->> 'amount')::numeric) = ${value.amount}::numeric AND (${v} ->> 'currencyId') = ${value.currencyId}::text)`;
      } else if (def.valueKind === 'numeric') {
        if (typeof value !== 'number') invalid(predicate.field, 'value_type_mismatch');
        eq = Prisma.sql`${numericGuard(rawText)} = ${value}::numeric`;
      } else if (def.valueKind === 'boolean') {
        if (typeof value !== 'boolean') invalid(predicate.field, 'value_type_mismatch');
        eq = Prisma.sql`${indColumn} @> ${JSON.stringify({ [def.id]: { v: value } })}::jsonb`;
      } else {
        if (typeof value !== 'string') invalid(predicate.field, 'value_type_mismatch');
        eq =
          predicate.op === 'eq'
            ? Prisma.sql`${indColumn} @> ${JSON.stringify({ [def.id]: { v: value } })}::jsonb`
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
      if (def.valueKind === 'money') {
        if (!isMoneyValue(value)) invalid(predicate.field, 'value_type_mismatch');
        return Prisma.sql`(${isMoneyGuard(v)} AND (${v} ->> 'currencyId') = ${value.currencyId}::text AND ((${v} ->> 'amount')::numeric) ${Prisma.raw(op)} ${value.amount}::numeric)`;
      }
      if (def.valueKind === 'numeric') {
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
      const clauses = (value as string[]).map((item) => {
        const asScalar = JSON.stringify({ [def.id]: { v: item } });
        return Prisma.sql`${indColumn} @> ${asScalar}::jsonb`;
      });
      return Prisma.sql`(${Prisma.join(clauses, ' OR ')})`;
    }
  }
}
