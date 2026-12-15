import {
  actorTokenKey,
  companyDayRangeToUtc,
  ErrorCode,
  isActorToken,
  normalizeFilterTree,
  resolveRelativeDateRange,
  type BetweenValue,
  type FilterGroup,
  type FilterOp,
  type FilterRule,
  type RelativeDateValue,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { escapeLikePattern } from '../database/like-pattern.js';
import { DomainException } from '../errors/domain-exception.js';
import {
  EMPTY_RESOLVED_ACTORS,
  type ResolvedActorResult,
} from '../ports/filter-actor-resolver.port.js';
import { companyTimeZone } from '../time/company-time.js';
import { dynamicFieldRuleSql, type CfFilterSqlContext } from './filter-tree-cf-sql.js';

/**
 * Главный SQL-движок универсальных фильтров (Контур А — курсорные журналы, #1319).
 * Принимает одно или несколько деревьев `FilterGroup` (до 2 уровней `AND/OR`) и строит
 * строго параметризованный `Prisma.Sql` поверх allowlist `FilterSqlSpec`.
 *
 * Инварианты безопасности:
 * - Ни один пользовательский строковый литерал не интерполируется в `Prisma.raw`.
 * - Неизвестное системное поле или несовместимый оператор → `422 LIST_FIELD_INVALID`.
 * - Отрицания на nullable-полях (`ne`, `not_in`, `not_contains`) сохраняют NULL-строки.
 */

const TRUE = Prisma.sql`true`;
const FALSE = Prisma.sql`false`;

/** Описание одного системного поля в `FilterSqlSpec`. */
export type FilterSqlFieldSpec =
  | {
      kind: 'uuid' | 'text' | 'enum' | 'numeric' | 'timestamptz' | 'date' | 'boolean';
      expr: Prisma.Sql;
    }
  | { kind: 'actor'; expr: Prisma.Sql }
  | { kind: 'department'; expr: Prisma.Sql }
  | {
      kind: 'custom_sql';
      build: (
        op: FilterOp,
        value: unknown,
        resolvedActors: ResolvedActorResult,
        now: Date,
      ) => Prisma.Sql;
    };

/** Карта разрешённых полей для одной сущности списка. */
export interface FilterSqlSpec extends CfFilterSqlContext {
  fields: Readonly<Record<string, FilterSqlFieldSpec>>;
}

/** Опции генерации SQL-выражения. */
export interface FilterTreeSqlOptions {
  /** Пропускать ли удалённые `cf.*`/`ind.*`/`ancestor.*` как `TRUE` (для `?viewId=`). */
  tolerateUnknownCustomFields?: boolean;
}

function invalid(field: string, reason: string): never {
  throw new DomainException(
    ErrorCode.LIST_FIELD_INVALID,
    'Filter field is not applicable',
    { field, reason },
    422,
  );
}

/** Строит SQL-условие `WHERE` для одного или массива деревьев (соединяя массив через `AND`). */
export function filterTreeSql(
  trees: FilterGroup | ReadonlyArray<FilterGroup | null | undefined> | null | undefined,
  spec: FilterSqlSpec,
  resolvedActors: ResolvedActorResult = EMPTY_RESOLVED_ACTORS,
  now: Date = new Date(),
  opts: FilterTreeSqlOptions = {},
): Prisma.Sql {
  const rawList = Array.isArray(trees) ? trees : trees ? [trees] : [];
  const clauses: Prisma.Sql[] = [];
  for (const t of rawList) {
    const norm = normalizeFilterTree(t);
    if (!norm) continue;
    clauses.push(groupSql(norm, spec, resolvedActors, now, opts));
  }
  if (clauses.length === 0) return TRUE;
  if (clauses.length === 1) return clauses[0]!;
  return Prisma.sql`(${Prisma.join(clauses, ' AND ')})`;
}

function groupSql(
  group: FilterGroup,
  spec: FilterSqlSpec,
  resolvedActors: ResolvedActorResult,
  now: Date,
  opts: FilterTreeSqlOptions,
): Prisma.Sql {
  const parts: Prisma.Sql[] = [];
  for (const item of group.items) {
    if (item.kind === 'rule') {
      parts.push(ruleSql(item, spec, resolvedActors, now, opts));
    } else if (item.items.length > 0) {
      const subParts = item.items.map((r) => ruleSql(r, spec, resolvedActors, now, opts));
      const sep = item.logic === 'or' ? ' OR ' : ' AND ';
      parts.push(Prisma.sql`(${Prisma.join(subParts, sep)})`);
    }
  }
  if (parts.length === 0) return TRUE;
  const sep = group.logic === 'or' ? ' OR ' : ' AND ';
  return Prisma.sql`(${Prisma.join(parts, sep)})`;
}

function ruleSql(
  rule: FilterRule,
  spec: FilterSqlSpec,
  resolvedActors: ResolvedActorResult,
  now: Date,
  opts: FilterTreeSqlOptions,
): Prisma.Sql {
  const dyn = dynamicFieldRuleSql(
    rule,
    spec,
    resolvedActors,
    now,
    opts.tolerateUnknownCustomFields ?? false,
  );
  if (dyn !== null) return dyn;

  const fieldSpec = spec.fields[rule.field];
  if (!fieldSpec) invalid(rule.field, 'unknown_field');

  if (fieldSpec.kind === 'custom_sql') {
    return fieldSpec.build(rule.op, rule.value, resolvedActors, now);
  }

  return systemFieldRuleSql(fieldSpec, rule, resolvedActors, now);
}

/** Разворачивает строку или `ActorToken` (или массив) в массив UUID для actor/department полей. */
export function expandActorIds(
  value: unknown,
  resolvedActors: ResolvedActorResult,
  useDepartments = false,
): string[] {
  const items = Array.isArray(value) ? value : [value];
  const out = new Set<string>();
  const map = useDepartments ? resolvedActors.deptIdsByToken : resolvedActors.userIdsByToken;
  for (const el of items) {
    if (typeof el === 'string') {
      out.add(el);
    } else if (isActorToken(el)) {
      for (const id of map.get(actorTokenKey(el)) ?? []) out.add(id);
    }
  }
  return [...out];
}

function systemFieldRuleSql(
  fieldSpec: Exclude<FilterSqlFieldSpec, { kind: 'custom_sql' }>,
  rule: FilterRule,
  resolvedActors: ResolvedActorResult,
  now: Date,
): Prisma.Sql {
  const { expr, kind } = fieldSpec;
  const tz = companyTimeZone();

  if (rule.op === 'empty') {
    return kind === 'text'
      ? Prisma.sql`(${expr} IS NULL OR btrim(${expr}) = '')`
      : Prisma.sql`(${expr} IS NULL)`;
  }
  if (rule.op === 'not_empty') {
    return kind === 'text'
      ? Prisma.sql`(${expr} IS NOT NULL AND btrim(${expr}) <> '')`
      : Prisma.sql`(${expr} IS NOT NULL)`;
  }

  if (kind === 'actor' || kind === 'department') {
    const ids = expandActorIds(rule.value, resolvedActors, kind === 'department');
    if (rule.op === 'eq' || rule.op === 'in') {
      if (ids.length === 0) return FALSE;
      return Prisma.sql`(${expr} = ANY(${ids}::uuid[]))`;
    }
    if (rule.op === 'ne' || rule.op === 'not_in') {
      if (ids.length === 0) return TRUE;
      return Prisma.sql`(${expr} IS NULL OR NOT (${expr} = ANY(${ids}::uuid[])))`;
    }
    invalid(rule.field, 'op_not_supported');
  }

  if (kind === 'timestamptz' || kind === 'date') {
    return dateFieldSql(expr, kind, rule, now, tz);
  }

  if (kind === 'boolean') {
    if (typeof rule.value !== 'boolean') invalid(rule.field, 'value_type_mismatch');
    if (rule.op === 'eq') return Prisma.sql`(${expr} = ${rule.value}::boolean)`;
    if (rule.op === 'ne') return Prisma.sql`(${expr} IS NULL OR ${expr} <> ${rule.value}::boolean)`;
    invalid(rule.field, 'op_not_supported');
  }

  if (kind === 'numeric') {
    return numericFieldSql(expr, rule);
  }

  // uuid | enum | text
  return textOrUuidFieldSql(expr, kind, rule);
}

function dateFieldSql(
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
    return parts.length > 0 ? Prisma.sql`(${Prisma.join(parts, ' AND ')})` : TRUE;
  }
  if (typeof rule.value !== 'string') invalid(rule.field, 'value_type_mismatch');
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
  if (!sqlOp) invalid(rule.field, 'op_not_supported');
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

function numericFieldSql(expr: Prisma.Sql, rule: FilterRule): Prisma.Sql {
  if (rule.op === 'between') {
    const b = rule.value as BetweenValue;
    const parts: Prisma.Sql[] = [];
    if (typeof b.from === 'number') parts.push(Prisma.sql`${expr} >= ${b.from}::numeric`);
    if (typeof b.to === 'number') parts.push(Prisma.sql`${expr} <= ${b.to}::numeric`);
    if (parts.length === 0) invalid(rule.field, 'value_type_mismatch');
    return Prisma.sql`(${Prisma.join(parts, ' AND ')})`;
  }
  if (typeof rule.value !== 'number') invalid(rule.field, 'value_type_mismatch');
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
  if (!sqlOp) invalid(rule.field, 'op_not_supported');
  return Prisma.sql`(${expr} ${Prisma.raw(sqlOp)} ${rule.value}::numeric)`;
}

function textOrUuidFieldSql(
  expr: Prisma.Sql,
  kind: 'uuid' | 'enum' | 'text',
  rule: FilterRule,
): Prisma.Sql {
  if (rule.op === 'contains' || rule.op === 'not_contains') {
    if (kind === 'uuid' || typeof rule.value !== 'string') invalid(rule.field, 'op_not_supported');
    const hit = Prisma.sql`(${expr} ILIKE ${`%${escapeLikePattern(rule.value)}%`})`;
    return rule.op === 'contains' ? hit : Prisma.sql`(${expr} IS NULL OR NOT ${hit})`;
  }
  if (rule.op === 'in' || rule.op === 'not_in') {
    const arr = Array.isArray(rule.value)
      ? rule.value.filter((x): x is string => typeof x === 'string')
      : [];
    if (arr.length === 0) return rule.op === 'in' ? FALSE : TRUE;
    const hit =
      kind === 'uuid'
        ? Prisma.sql`(${expr} = ANY(${arr}::uuid[]))`
        : Prisma.sql`(${expr} = ANY(${arr}::text[]))`;
    return rule.op === 'in' ? hit : Prisma.sql`(${expr} IS NULL OR NOT ${hit})`;
  }
  if (rule.op === 'eq' || rule.op === 'ne') {
    if (typeof rule.value !== 'string') invalid(rule.field, 'value_type_mismatch');
    const eq =
      kind === 'uuid'
        ? Prisma.sql`(${expr} = ${rule.value}::uuid)`
        : Prisma.sql`(${expr} = ${rule.value}::text)`;
    return rule.op === 'eq' ? eq : Prisma.sql`(${expr} IS NULL OR NOT ${eq})`;
  }
  invalid(rule.field, 'op_not_supported');
}
