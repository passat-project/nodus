import {
  actorTokenKey,
  isActorToken,
  normalizeFilterTree,
  type FilterGroup,
  type FilterOp,
  type FilterRule,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import {
  EMPTY_RESOLVED_ACTORS,
  type ResolvedActorResult,
} from '../ports/filter-actor-resolver.port.js';
import { companyTimeZone } from '../time/company-time.js';
import { invalidFilterField, SQL_FALSE, SQL_TRUE } from './filter-tree-cf-ops.js';
import { dynamicFieldRuleSql, type CfFilterSqlContext } from './filter-tree-cf-sql.js';
import { dateFieldSql, numericFieldSql, textOrUuidFieldSql } from './filter-tree-system-fields.js';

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
  if (clauses.length === 0) return SQL_TRUE;
  if (clauses.length === 1) return clauses[0]!;
  return Prisma.sql`(${Prisma.join(clauses, ' AND ')})`;
}

/** Собирает SQL-выражение для группы правил и вложенных подгрупп. */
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
  if (parts.length === 0) return SQL_TRUE;
  const sep = group.logic === 'or' ? ' OR ' : ' AND ';
  return Prisma.sql`(${Prisma.join(parts, sep)})`;
}

/** Строит SQL-предикат для одного правила (динамическое поле или системное из allowlist). */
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

  if (!Object.hasOwn(spec.fields, rule.field)) invalidFilterField(rule.field, 'unknown_field');
  const fieldSpec = spec.fields[rule.field]!;

  if (fieldSpec.kind === 'custom_sql') {
    return fieldSpec.build(rule.op, rule.value, resolvedActors, now);
  }

  return systemFieldRuleSql(fieldSpec, rule, resolvedActors, now);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Разворачивает строку или `ActorToken` (или массив) в массив валидных UUID для actor/department полей. */
export function expandActorIds(
  value: unknown,
  resolvedActors: ResolvedActorResult,
  useDepartments = false,
  fieldForError?: string,
): string[] {
  const items = Array.isArray(value) ? value : [value];
  const out = new Set<string>();
  const map = useDepartments ? resolvedActors.deptIdsByToken : resolvedActors.userIdsByToken;
  for (const el of items) {
    if (typeof el === 'string') {
      if (fieldForError && !UUID_RE.test(el)) {
        invalidFilterField(fieldForError, 'invalid_uuid');
      }
      if (UUID_RE.test(el) || !fieldForError) out.add(el);
    } else if (isActorToken(el)) {
      for (const id of map.get(actorTokenKey(el)) ?? []) out.add(id);
    }
  }
  return [...out];
}

/** Диспетчер SQL-условий по типу системного поля. */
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
    const ids = expandActorIds(rule.value, resolvedActors, kind === 'department', rule.field);
    if (rule.op === 'eq' || rule.op === 'in') {
      if (ids.length === 0) return SQL_FALSE;
      return Prisma.sql`(${expr} = ANY(${ids}::uuid[]))`;
    }
    if (rule.op === 'ne' || rule.op === 'not_in') {
      if (ids.length === 0) return SQL_TRUE;
      return Prisma.sql`(${expr} IS NULL OR NOT (${expr} = ANY(${ids}::uuid[])))`;
    }
    invalidFilterField(rule.field, 'op_not_supported');
  }

  if (kind === 'timestamptz' || kind === 'date') {
    return dateFieldSql(expr, kind, rule, now, tz);
  }

  if (kind === 'boolean') {
    if (typeof rule.value !== 'boolean') invalidFilterField(rule.field, 'value_type_mismatch');
    if (rule.op === 'eq') return Prisma.sql`(${expr} = ${rule.value}::boolean)`;
    if (rule.op === 'ne') return Prisma.sql`(${expr} IS NULL OR ${expr} <> ${rule.value}::boolean)`;
    invalidFilterField(rule.field, 'op_not_supported');
  }

  if (kind === 'numeric') {
    return numericFieldSql(expr, rule);
  }

  return textOrUuidFieldSql(expr, kind, rule);
}
