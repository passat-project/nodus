import { ErrorCode, type ConditionPredicate } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { DomainException } from '../errors/domain-exception.js';
import type { FieldSql } from './list-ext-sql.js';

/**
 * SQL-перевод поля «Папка выше типа …» (`ancestor.<kindId>`, #469) поверх
 * вычисленной в CTE `tree` JSONB-карты `ancestor_map` (`kindId → { id, name, sortKey }`).
 * Строго параметризовано; предок ищется только внутри текущего `project_id`.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_IN_ANY = 50;

function invalid(field: string, reason: string): never {
  throw new DomainException(
    ErrorCode.LIST_FIELD_INVALID,
    'List field is not applicable',
    { field, reason },
    422,
  );
}

/** Выражение UUID ближайшего предка указанного типа папки (для GROUP BY / фильтров). */
export function ancestorFieldSql(ancestorColumn: Prisma.Sql, kindId: string): FieldSql {
  return {
    expr: Prisma.sql`(${ancestorColumn} -> ${kindId} ->> 'id')`,
    cast: 'text',
  };
}

/** Выражение ключа сортировки ближайшего предка по дереву проекта (`COLLATE "C"` для байтового порядка base62). */
export function ancestorSortExprSql(ancestorColumn: Prisma.Sql, kindId: string): Prisma.Sql {
  return Prisma.sql`((${ancestorColumn} -> ${kindId} ->> 'sortKey') COLLATE "C")`;
}

/** Заполнен ли ближайший предок указанного типа папки. */
export function ancestorFilledSql(ancestorColumn: Prisma.Sql, kindId: string): Prisma.Sql {
  return Prisma.sql`((${ancestorColumn} -> ${kindId} ->> 'id') IS NOT NULL)`;
}

/** Предикат фильтра `field` по полю `ancestor.<kindId>` (`eq`/`ne`/`in_any`/`filled`/`not_filled`). */
export function ancestorPredicateSql(
  ancestorColumn: Prisma.Sql,
  kindId: string,
  predicate: Extract<ConditionPredicate, { kind: 'field' }>,
): Prisma.Sql {
  const filled = ancestorFilledSql(ancestorColumn, kindId);
  const idExpr = ancestorFieldSql(ancestorColumn, kindId).expr;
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

  switch (predicate.op) {
    case 'eq':
    case 'ne': {
      if (typeof value !== 'string' || !UUID_RE.test(value)) {
        invalid(predicate.field, 'value_type_mismatch');
      }
      const eq = Prisma.sql`(${idExpr} = ${value}::text)`;
      return predicate.op === 'eq' ? eq : Prisma.sql`(NOT (${filled} AND ${eq}))`;
    }
    case 'in_any': {
      if (
        !Array.isArray(value) ||
        value.length === 0 ||
        value.length > MAX_IN_ANY ||
        value.some((item) => typeof item !== 'string' || !UUID_RE.test(item))
      ) {
        invalid(predicate.field, 'value_type_mismatch');
      }
      return Prisma.sql`(${idExpr} IN (${Prisma.join(
        (value as string[]).map((id) => Prisma.sql`${id}::text`),
        ', ',
      )}))`;
    }
    default:
      invalid(predicate.field, 'unsupported_operator');
  }
}
