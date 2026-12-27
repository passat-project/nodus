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

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Проверяет корректность UUID для системных полей `kind === 'uuid'` (422 вместо PG 500). */
function assertUuid(val: string, field: string): string {
  if (!UUID_RE.test(val)) invalidFilterField(field, 'invalid_uuid');
  return val;
}

/** Проверяет, является ли строка реальной календарной датой `YYYY-MM-DD` с годом `0001..9999` (отсекает `0000-01-01` и `2026-99-99`, #1918). */
function isValidCalendarDay(raw: string): boolean {
  const m = ISO_DAY_RE.exec(raw);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 1 || y > 9999) return false;
  const dt = new Date(0);
  dt.setUTCFullYear(y, mo - 1, d);
  return dt.getUTCFullYear() === y && dt.getUTCMonth() + 1 === mo && dt.getUTCDate() === d;
}

/** Валидирует дату `YYYY-MM-DD` для колонки `date` (422 при невалидной строке). */
function assertCalendarDay(raw: string, field: string): string {
  if (!isValidCalendarDay(raw)) invalidFilterField(field, 'invalid_date');
  return raw;
}

/** Парсит `YYYY-MM-DD` или ISO-дату в `Date` для колонки `timestamptz` (422 при `Invalid Date`, годе `0000` или отрицательном годе, #1918). */
function parseTimestamptz(
  raw: string,
  field: string,
  tz: string,
  boundary: 'start' | 'end' = 'start',
): Date {
  if (ISO_DAY_RE.test(raw)) {
    assertCalendarDay(raw, field);
    const r = companyDayRangeToUtc(raw, raw, tz);
    return boundary === 'end' ? r.toUtc : r.fromUtc;
  }
  const trimmed = raw.trim();
  if (trimmed.startsWith('-') || /^0{4}-/.test(trimmed)) {
    invalidFilterField(field, 'invalid_date');
  }
  const dt = new Date(trimmed);
  const year = dt.getUTCFullYear();
  if (Number.isNaN(dt.getTime()) || year < 1 || year > 9999) {
    invalidFilterField(field, 'invalid_date');
  }
  return dt;
}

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
        parts.push(Prisma.sql`${expr} >= ${assertCalendarDay(b.from, rule.field)}::date`);
      } else {
        const dt = parseTimestamptz(b.from, rule.field, tz, 'start');
        parts.push(Prisma.sql`${expr} >= ${dt}::timestamptz`);
      }
    }
    if (typeof b.to === 'string') {
      if (kind === 'date') {
        parts.push(Prisma.sql`${expr} <= ${assertCalendarDay(b.to, rule.field)}::date`);
      } else if (ISO_DAY_RE.test(b.to)) {
        const dt = parseTimestamptz(b.to, rule.field, tz, 'end');
        parts.push(Prisma.sql`${expr} < ${dt}::timestamptz`);
      } else {
        parts.push(
          Prisma.sql`${expr} <= ${parseTimestamptz(b.to, rule.field, tz, 'start')}::timestamptz`,
        );
      }
    }
    return parts.length > 0 ? Prisma.sql`(${Prisma.join(parts, ' AND ')})` : SQL_TRUE;
  }
  if (typeof rule.value !== 'string') invalidFilterField(rule.field, 'value_type_mismatch');
  if (rule.op === 'eq' || rule.op === 'ne') {
    if (kind === 'timestamptz' && ISO_DAY_RE.test(rule.value)) {
      assertCalendarDay(rule.value, rule.field);
      const r = companyDayRangeToUtc(rule.value, rule.value, tz);
      const hit = Prisma.sql`(${expr} >= ${r.fromUtc}::timestamptz AND ${expr} < ${r.toUtc}::timestamptz)`;
      return rule.op === 'eq' ? hit : Prisma.sql`(${expr} IS NULL OR NOT ${hit})`;
    }
    const cmp =
      kind === 'date'
        ? Prisma.sql`(${expr} = ${assertCalendarDay(rule.value, rule.field)}::date)`
        : Prisma.sql`(${expr} = ${parseTimestamptz(rule.value, rule.field, tz, 'start')}::timestamptz)`;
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
  if (kind === 'date') {
    return Prisma.sql`(${expr} ${Prisma.raw(sqlOp)} ${assertCalendarDay(rule.value, rule.field)}::date)`;
  }
  const isDay = ISO_DAY_RE.test(rule.value);
  const dt = parseTimestamptz(
    rule.value,
    rule.field,
    tz,
    isDay && (rule.op === 'gt' || rule.op === 'lte') ? 'end' : 'start',
  );
  const adjustedOp = isDay && rule.op === 'lte' ? '<' : isDay && rule.op === 'gt' ? '>=' : sqlOp;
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
        ? Prisma.sql`(${expr} = ANY(${arr.map((id) => assertUuid(id, rule.field))}::uuid[]))`
        : Prisma.sql`(${expr} = ANY(${arr}::text[]))`;
    return rule.op === 'in' ? hit : Prisma.sql`(${expr} IS NULL OR NOT ${hit})`;
  }
  if (rule.op === 'eq' || rule.op === 'ne') {
    if (typeof rule.value !== 'string') invalidFilterField(rule.field, 'value_type_mismatch');
    const eq =
      kind === 'uuid'
        ? Prisma.sql`(${expr} = ${assertUuid(rule.value, rule.field)}::uuid)`
        : Prisma.sql`(${expr} = ${rule.value}::text)`;
    return rule.op === 'eq' ? eq : Prisma.sql`(${expr} IS NULL OR NOT ${eq})`;
  }
  invalidFilterField(rule.field, 'op_not_supported');
}
