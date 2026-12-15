import {
  companyDayRangeToUtc,
  resolveRelativeDateRange,
  type BetweenValue,
  type FilterRule,
  type RelativeDateValue,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { escapeLikePattern } from '../database/like-pattern.js';
import { invalidFilterField, SQL_FALSE, SQL_TRUE } from './filter-tree-cf-ops.js';

/** SQL-условия для системных полей дат (`date` и `timestamptz`). */
export function dateFieldSql(
  expr: Prisma.Sql,
  kind: 'timestamptz' | 'date',
  rule: FilterRule,
  now: Date,
  tz: string,
): Prisma.Sql {
  if (rule.op === 'date_relative') {
    const r = resolveRelativeDateRange(rule.value as RelativeDateValue, now, tz);
    return kind === 'date'
      ? Prisma.sql`(${expr} >= ${r.fromDay}::date AND ${expr} <= ${r.toDay}::date)`
      : Prisma.sql`(${expr} >= ${r.fromUtc}::timestamptz AND ${expr} < ${r.toUtc}::timestamptz)`;
  }
  if (rule.op === 'between') {
    const b = rule.value as BetweenValue;
    const parts: Prisma.Sql[] = [];
    if (typeof b.from === 'string') {
      if (kind === 'date') {
        parts.push(Prisma.sql`${expr} >= ${b.from}::date`);
      } else {
        const dt = /^\d{4}-\d{2}-\d{2}$/.test(b.from)
          ? companyDayRangeToUtc(b.from, b.from, tz).fromUtc
          : new Date(b.from);
        parts.push(Prisma.sql`${expr} >= ${dt}::timestamptz`);
      }
    }
    if (typeof b.to === 'string') {
      if (kind === 'date') {
        parts.push(Prisma.sql`${expr} <= ${b.to}::date`);
      } else if (/^\d{4}-\d{2}-\d{2}$/.test(b.to)) {
        const dt = companyDayRangeToUtc(b.to, b.to, tz).toUtc;
        parts.push(Prisma.sql`${expr} < ${dt}::timestamptz`);
      } else {
        parts.push(Prisma.sql`${expr} <= ${new Date(b.to)}::timestamptz`);
      }
    }
    return parts.length > 0 ? Prisma.sql`(${Prisma.join(parts, ' AND ')})` : SQL_TRUE;
  }
  if (typeof rule.value !== 'string') invalidFilterField(rule.field, 'value_type_mismatch');
  if (rule.op === 'eq' || rule.op === 'ne') {
    if (kind === 'timestamptz' && /^\d{4}-\d{2}-\d{2}$/.test(rule.value)) {
      const r = companyDayRangeToUtc(rule.value, rule.value, tz);
      const hit = Prisma.sql`(${expr} >= ${r.fromUtc}::timestamptz AND ${expr} < ${r.toUtc}::timestamptz)`;
      return rule.op === 'eq' ? hit : Prisma.sql`(${expr} IS NULL OR NOT ${hit})`;
    }
    const cmp =
      kind === 'date'
        ? Prisma.sql`(${expr} = ${rule.value}::date)`
        : Prisma.sql`(${expr} = ${new Date(rule.value)}::timestamptz)`;
    return rule.op === 'eq' ? cmp : Prisma.sql`(${expr} IS NULL OR NOT ${cmp})`;
  }
  const sqlOp =
    rule.op === 'gt'
      ? '>'
      : rule.op === 'gte'
        ? '>='
        : rule.op === 'lt'
          ? '<'
          : rule.op === 'lte'
            ? '<='
            : null;
  if (!sqlOp) invalidFilterField(rule.field, 'op_not_supported');
  if (kind === 'date') return Prisma.sql`(${expr} ${Prisma.raw(sqlOp)} ${rule.value}::date)`;
  const dt = /^\d{4}-\d{2}-\d{2}$/.test(rule.value)
    ? rule.op === 'gt' || rule.op === 'lte'
      ? companyDayRangeToUtc(rule.value, rule.value, tz).toUtc
      : companyDayRangeToUtc(rule.value, rule.value, tz).fromUtc
    : new Date(rule.value);
  const adjustedOp =
    /^\d{4}-\d{2}-\d{2}$/.test(rule.value) && rule.op === 'lte'
      ? '<'
      : /^\d{4}-\d{2}-\d{2}$/.test(rule.value) && rule.op === 'gt'
        ? '>='
        : sqlOp;
  return Prisma.sql`(${expr} ${Prisma.raw(adjustedOp)} ${dt}::timestamptz)`;
}

/** SQL-условия для числовых системных полей. */
export function numericFieldSql(expr: Prisma.Sql, rule: FilterRule): Prisma.Sql {
  if (rule.op === 'between') {
    const b = rule.value as BetweenValue;
    const parts: Prisma.Sql[] = [];
    if (typeof b.from === 'number') parts.push(Prisma.sql`${expr} >= ${b.from}::numeric`);
    if (typeof b.to === 'number') parts.push(Prisma.sql`${expr} <= ${b.to}::numeric`);
    if (parts.length === 0) invalidFilterField(rule.field, 'value_type_mismatch');
    return Prisma.sql`(${Prisma.join(parts, ' AND ')})`;
  }
  if (typeof rule.value !== 'number') invalidFilterField(rule.field, 'value_type_mismatch');
  if (rule.op === 'eq') return Prisma.sql`(${expr} = ${rule.value}::numeric)`;
  if (rule.op === 'ne') return Prisma.sql`(${expr} IS NULL OR ${expr} <> ${rule.value}::numeric)`;
  const sqlOp =
    rule.op === 'gt'
      ? '>'
      : rule.op === 'gte'
        ? '>='
        : rule.op === 'lt'
          ? '<'
          : rule.op === 'lte'
            ? '<='
            : null;
  if (!sqlOp) invalidFilterField(rule.field, 'op_not_supported');
  return Prisma.sql`(${expr} ${Prisma.raw(sqlOp)} ${rule.value}::numeric)`;
}

/** SQL-условия для строковых, enum и uuid системных полей. */
export function textOrUuidFieldSql(
  expr: Prisma.Sql,
  kind: 'uuid' | 'enum' | 'text',
  rule: FilterRule,
): Prisma.Sql {
  if (rule.op === 'contains' || rule.op === 'not_contains') {
    if (kind === 'uuid' || typeof rule.value !== 'string') {
      invalidFilterField(rule.field, 'op_not_supported');
    }
    const hit = Prisma.sql`(${expr} ILIKE ${`%${escapeLikePattern(rule.value)}%`})`;
    return rule.op === 'contains' ? hit : Prisma.sql`(${expr} IS NULL OR NOT ${hit})`;
  }
  if (rule.op === 'in' || rule.op === 'not_in') {
    const arr = Array.isArray(rule.value)
      ? rule.value.filter((x): x is string => typeof x === 'string')
      : [];
    if (arr.length === 0) return rule.op === 'in' ? SQL_FALSE : SQL_TRUE;
    const hit =
      kind === 'uuid'
        ? Prisma.sql`(${expr} = ANY(${arr}::uuid[]))`
        : Prisma.sql`(${expr} = ANY(${arr}::text[]))`;
    return rule.op === 'in' ? hit : Prisma.sql`(${expr} IS NULL OR NOT ${hit})`;
  }
  if (rule.op === 'eq' || rule.op === 'ne') {
    if (typeof rule.value !== 'string') invalidFilterField(rule.field, 'value_type_mismatch');
    const eq =
      kind === 'uuid'
        ? Prisma.sql`(${expr} = ${rule.value}::uuid)`
        : Prisma.sql`(${expr} = ${rule.value}::text)`;
    return rule.op === 'eq' ? eq : Prisma.sql`(${expr} IS NULL OR NOT ${eq})`;
  }
  invalidFilterField(rule.field, 'op_not_supported');
}
