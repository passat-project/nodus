import {
  ancestorKindIdOfKey,
  companyDayRangeToUtc,
  customFieldIdOfKey,
  indicatorIdOfKey,
  isMultipleCustomField,
  resolveRelativeDateRange,
  type BetweenValue,
  type FilterRule,
  type RelativeDateValue,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { escapeLikePattern } from '../database/like-pattern.js';
import type { ResolvedActorResult } from '../ports/filter-actor-resolver.port.js';
import { companyTimeZone } from '../time/company-time.js';
import {
  ancestorRuleSql,
  betweenJsonSql,
  cfFilledSql,
  compareJsonSql,
  expandDynamicIds,
  indicatorRuleSql,
  invalidFilterField,
  scalarJsonEqSql,
  SQL_FALSE,
  SQL_TRUE,
} from './filter-tree-cf-ops.js';
import type { ListCfDef, ListIndicatorDef } from './list-ext-sql.js';

/**
 * SQL-перевод правил `FilterRule` по кастомным атрибутам (`cf.<uuid>`), показателям
 * папок (`ind.<uuid>`) и предкам (`ancestor.<kindId>`) (#1319).
 * Все значения строго параметризованы; для `eq`/`in` по JSONB используется `@>` (GIN).
 */

/** Контекст динамических полей фильтрации для SQL-генератора. */
export interface CfFilterSqlContext {
  cfColumn?: Prisma.Sql;
  defs?: ReadonlyMap<string, ListCfDef>;
  indicatorColumn?: Prisma.Sql;
  indicatorDefs?: ReadonlyMap<string, ListIndicatorDef>;
  ancestorColumn?: Prisma.Sql;
  ancestorKindIds?: ReadonlySet<string>;
  /** Скрытые секретные проекты актёра для маскировки ссылочных `cf.*` типа `project` (#1749, I8). */
  hiddenProjectIds?: readonly string[];
  /** Проверенные видимые актёру UUID ссылочных `cf.*` (`task`/`letter`/`node`/`registry_row`). */
  visibleRefIdsByType?: Readonly<
    Partial<Record<'task' | 'letter' | 'node' | 'registry_row', ReadonlySet<string>>>
  >;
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
      if (tolerateUnknown) return SQL_TRUE;
      invalidFilterField(rule.field, 'unknown_ancestor');
    }
    return ancestorRuleSql(ctx.ancestorColumn, ancKind, rule);
  }

  const indId = indicatorIdOfKey(rule.field);
  if (indId !== null) {
    const indDef = ctx.indicatorDefs?.get(indId);
    if (!ctx.indicatorColumn || !indDef) {
      if (tolerateUnknown) return SQL_TRUE;
      invalidFilterField(rule.field, 'unknown_indicator');
    }
    return indicatorRuleSql(ctx.indicatorColumn, indDef, rule, now);
  }

  const fieldId = customFieldIdOfKey(rule.field);
  if (fieldId === null) return null;

  const def = ctx.defs?.get(fieldId);
  if (!ctx.cfColumn || !def) {
    if (tolerateUnknown) return SQL_TRUE;
    invalidFilterField(rule.field, 'unknown_custom_field');
  }

  return customFieldRuleSql(
    ctx.cfColumn,
    def,
    rule,
    resolvedActors,
    now,
    ctx.hiddenProjectIds ?? [],
    ctx.visibleRefIdsByType,
  );
}

/** Ссылочные UUID-типы, для которых текстовый `contains`/`not_contains` запрещён (защита от перебора UUID, I8). */
const UUID_REF_FIELD_TYPES = new Set(['project', 'task', 'letter', 'node', 'registry_row']);

/** SQL для кастомного атрибута `cf.<uuid>` всех типов (вкл. 5 ссылочных и пользователей/отделы). */
function customFieldRuleSql(
  cfCol: Prisma.Sql,
  def: ListCfDef,
  rule: FilterRule,
  resolvedActors: ResolvedActorResult,
  now: Date,
  hiddenProjectIds: readonly string[],
  visibleRefIdsByType?: CfFilterSqlContext['visibleRefIdsByType'],
): Prisma.Sql {
  const isMulti = isMultipleCustomField(def);
  const rawFilled = cfFilledSql(cfCol, def.id);
  const v = Prisma.sql`(${cfCol} -> ${def.id})`;
  const raw = Prisma.sql`(${v} #>> '{}')`;
  const tz = companyTimeZone();
  const hasHiddenProjects = def.type === 'project' && hiddenProjectIds.length > 0;
  const hiddenSet = hasHiddenProjects ? new Set(hiddenProjectIds) : null;
  // Если в ссылочном поле `project` лежат только скрытые секретные проекты, для актёра поле пусто (fail-closed, I8).
  const filled = hasHiddenProjects
    ? isMulti
      ? Prisma.sql`(${rawFilled} AND CASE
          WHEN jsonb_typeof(${v}) = 'array' THEN EXISTS (
            SELECT 1 FROM jsonb_array_elements_text(${v}) AS elem
            WHERE NOT (elem = ANY(${[...hiddenProjectIds]}::text[]))
          )
          WHEN jsonb_typeof(${v}) = 'string' THEN NOT ((${cfCol} ->> ${def.id}) = ANY(${[...hiddenProjectIds]}::text[]))
          ELSE false
        END)`
      : Prisma.sql`(${rawFilled} AND NOT ((${cfCol} ->> ${def.id}) = ANY(${[...hiddenProjectIds]}::text[])))`
    : rawFilled;

  if (rule.op === 'empty') return Prisma.sql`(NOT ${filled})`;
  if (rule.op === 'not_empty') return filled;

  const isActorField = def.type === 'user';
  const isDeptField = def.type === 'department';
  const isNumeric = def.type === 'number' || def.type === 'duration';
  const isMoneyField = def.type === 'money';
  const isDate = def.type === 'date';
  const isDatetime = def.type === 'datetime';

  if (rule.op === 'date_relative') {
    if (!isDate && !isDatetime) invalidFilterField(rule.field, 'op_not_supported');
    const r = resolveRelativeDateRange(rule.value as RelativeDateValue, now, tz);
    if (isDate) {
      return Prisma.sql`(${filled} AND ${raw} >= ${r.fromDay}::text AND ${raw} <= ${r.toDay}::text)`;
    }
    return Prisma.sql`(${filled} AND ${raw} >= ${r.fromUtc.toISOString()}::text AND ${raw} < ${r.toUtc.toISOString()}::text)`;
  }

  if (rule.op === 'between') {
    if (UUID_REF_FIELD_TYPES.has(def.type)) invalidFilterField(rule.field, 'op_not_supported');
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
    if (UUID_REF_FIELD_TYPES.has(def.type)) invalidFilterField(rule.field, 'op_not_supported');
    if (typeof rule.value !== 'string') invalidFilterField(rule.field, 'value_type_mismatch');
    const hit = Prisma.sql`${raw} ILIKE ${`%${escapeLikePattern(rule.value)}%`}`;
    return rule.op === 'contains' ? hit : Prisma.sql`(NOT ${filled} OR NOT ${hit})`;
  }

  const visibleRefSet =
    def.type === 'task' ||
    def.type === 'letter' ||
    def.type === 'node' ||
    def.type === 'registry_row'
      ? visibleRefIdsByType?.[def.type]
      : undefined;

  /** Отсекает скрытые секретные проекты и невидимые ссылочные UUID из списка искомых ID (I8). */
  const filterVisibleIds = (ids: readonly string[]): string[] =>
    ids.filter((id) => {
      if (hiddenSet?.has(id)) return false;
      if (visibleRefSet && !visibleRefSet.has(id)) return false;
      return true;
    });

  /** Собирает условие совпадения скалярного JSONB-поля со списком `ids` без взрыва числа OR-веток (perf). */
  const scalarIdsHitSql = (ids: readonly string[]): Prisma.Sql =>
    ids.length > 16
      ? Prisma.sql`(${filled} AND (${cfCol} ->> ${def.id}) = ANY(${ids}::text[]))`
      : Prisma.sql`(${Prisma.join(
          ids.map((id) => Prisma.sql`${cfCol} @> ${JSON.stringify({ [def.id]: id })}::jsonb`),
          ' OR ',
        )})`;

  /**
   * Собирает условие пересечения множественного JSONB-поля (массив или толерантный скаляр)
   * со списком `ids` (#1748): для ≤ 16 значений использует GIN-дружественный `@>`,
   * для > 16 — безопасный `CASE WHEN jsonb_typeof(...)` без риска ошибки PG 22023.
   */
  const multiIdsHitSql = (ids: readonly string[]): Prisma.Sql =>
    ids.length <= 16
      ? Prisma.sql`(${Prisma.join(
          ids.flatMap((id) => [
            Prisma.sql`${cfCol} @> ${JSON.stringify({ [def.id]: [id] })}::jsonb`,
            Prisma.sql`${cfCol} @> ${JSON.stringify({ [def.id]: id })}::jsonb`,
          ]),
          ' OR ',
        )})`
      : Prisma.sql`(${filled} AND CASE
          WHEN jsonb_typeof(${v}) = 'array' THEN EXISTS (
            SELECT 1 FROM jsonb_array_elements_text(${v}) AS elem WHERE elem = ANY(${ids}::text[])
          )
          WHEN jsonb_typeof(${v}) = 'string' THEN (${cfCol} ->> ${def.id}) = ANY(${ids}::text[])
          ELSE false
        END)`;

  if (rule.op === 'in' || rule.op === 'not_in') {
    const rawIds =
      isActorField || isDeptField
        ? expandDynamicIds(rule.value, resolvedActors, isDeptField)
        : Array.isArray(rule.value)
          ? rule.value.filter((x): x is string => typeof x === 'string')
          : [];
    const ids = filterVisibleIds(rawIds);
    if (ids.length === 0) return rule.op === 'in' ? SQL_FALSE : SQL_TRUE;
    const hit = isMulti ? multiIdsHitSql(ids) : scalarIdsHitSql(ids);
    return rule.op === 'in' ? hit : Prisma.sql`(NOT (${filled} AND ${hit}))`;
  }

  if (rule.op === 'eq' || rule.op === 'ne') {
    if (isActorField || isDeptField) {
      const ids = expandDynamicIds(rule.value, resolvedActors, isDeptField);
      if (ids.length === 0) return rule.op === 'eq' ? SQL_FALSE : SQL_TRUE;
      const hit = isMulti ? multiIdsHitSql(ids) : scalarIdsHitSql(ids);
      return rule.op === 'eq' ? hit : Prisma.sql`(NOT (${filled} AND ${hit}))`;
    }
    if (isDatetime && typeof rule.value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rule.value)) {
      const r = companyDayRangeToUtc(rule.value, rule.value, tz);
      const hit = Prisma.sql`(${filled} AND ${raw} >= ${r.fromUtc.toISOString()}::text AND ${raw} < ${r.toUtc.toISOString()}::text)`;
      return rule.op === 'eq' ? hit : Prisma.sql`(NOT ${hit})`;
    }
    if (def.type === 'bool') {
      if (typeof rule.value !== 'boolean') invalidFilterField(rule.field, 'value_type_mismatch');
      const eq = Prisma.sql`${cfCol} @> ${JSON.stringify({ [def.id]: rule.value })}::jsonb`;
      return rule.op === 'eq' ? eq : Prisma.sql`(NOT (${filled} AND ${eq}))`;
    }
    if (!isNumeric && !isMoneyField && typeof rule.value === 'string') {
      if (hiddenSet?.has(rule.value) || (visibleRefSet && !visibleRefSet.has(rule.value))) {
        return rule.op === 'eq' ? SQL_FALSE : SQL_TRUE;
      }
      if (isMulti) {
        const hit = multiIdsHitSql([rule.value]);
        return rule.op === 'eq' ? hit : Prisma.sql`(NOT (${filled} AND ${hit}))`;
      }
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

  if (UUID_REF_FIELD_TYPES.has(def.type)) invalidFilterField(rule.field, 'op_not_supported');
  return compareJsonSql(v, raw, isMoneyField, isNumeric, rule.op, rule.value, rule.field);
}
