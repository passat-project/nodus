import {
  ancestorKindIdOfKey,
  customFieldIdOfKey,
  ErrorCode,
  indicatorIdOfKey,
  type ListField,
  type ListSystemField,
  type ListTotal,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { DomainException } from '../errors/domain-exception.js';
import { companyTimeZone } from '../time/company-time.js';
import { ancestorFilledSql } from './list-ancestor-sql.js';
import { indicatorFilledSql } from './list-indicator-sql.js';
import { fieldSql, filledSql, ISO_DATETIME_TEXT, type ListSqlContext } from './list-ext-sql.js';

function invalid(field: ListField, reason: string): never {
  throw new DomainException(
    ErrorCode.LIST_FIELD_INVALID,
    'List field is not applicable',
    { field, reason },
    422,
  );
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
  const agg = total.fn === 'max' ? 'max' : 'min';
  if (numeric) {
    return Prisma.sql`${Prisma.raw(agg)}(${field.expr})::float8`;
  }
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
