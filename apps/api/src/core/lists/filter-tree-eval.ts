import {
  companyDayRangeToUtc,
  customFieldIdOfKey,
  ErrorCode,
  isActorToken,
  normalizeFilterTree,
  resolveRelativeDateRange,
  type BetweenValue,
  type FilterGroup,
  type FilterRule,
  type MoneyValue,
  type RelativeDateValue,
} from '@nodus/contracts';

import { DomainException } from '../errors/domain-exception.js';
import {
  EMPTY_RESOLVED_ACTORS,
  type ResolvedActorResult,
} from '../ports/filter-actor-resolver.port.js';
import { companyTimeZone } from '../time/company-time.js';
import { expandActorIds } from './filter-tree-sql.js';

/**
 * Пост-масочный evaluator универсальных фильтров (Контур Б — оконные календарные сущности:
 * `calendar_events`, `resource_bookings`, `absences`, #1319).
 *
 * Вызывается строго ПОСЛЕ маскировки DTO (`canSeeRowDetails`, `opaqueBusy`, `publicAbsenceType`),
 * поэтому скрытые поля уже занулены/замаскированы до оценки условий (100% zero-oracle).
 */

export type FilterEvalFieldKind =
  'scalar' | 'array' | 'date' | 'boolean' | 'actor' | 'department' | 'numeric';

export interface FilterEvalFieldSpec<T> {
  kind: FilterEvalFieldKind;
  get: (item: T) => unknown;
}

export interface FilterEvalSpec<T> {
  fields: Readonly<Record<string, FilterEvalFieldSpec<T>>>;
  /** Доступ к кастомным полям записи (если сущность поддерживает `cf.*`, напр. `resource_bookings`). */
  getCustomFields?: (item: T) => Record<string, unknown> | null | undefined;
}

export interface FilterTreeEvalOptions {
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

function isEmpty(val: unknown): boolean {
  if (val === null || val === undefined) return true;
  if (typeof val === 'string') return val.trim() === '';
  if (Array.isArray(val)) return val.length === 0;
  return false;
}

function isMoney(val: unknown): val is MoneyValue {
  return (
    typeof val === 'object' &&
    val !== null &&
    'amount' in val &&
    'currencyId' in val &&
    typeof (val as MoneyValue).amount === 'number' &&
    typeof (val as MoneyValue).currencyId === 'string'
  );
}

/** Оценивает одно или несколько деревьев `FilterGroup` (AND) на уже замаскированной записи. */
export function evalFilterTree<T>(
  trees: FilterGroup | ReadonlyArray<FilterGroup | null | undefined> | null | undefined,
  item: T,
  spec: FilterEvalSpec<T>,
  resolvedActors: ResolvedActorResult = EMPTY_RESOLVED_ACTORS,
  now: Date = new Date(),
  opts: FilterTreeEvalOptions = {},
): boolean {
  const list = Array.isArray(trees) ? trees : trees ? [trees] : [];
  for (const t of list) {
    const norm = normalizeFilterTree(t);
    if (!norm) continue;
    if (!evalGroup(norm, item, spec, resolvedActors, now, opts)) return false;
  }
  return true;
}

function evalGroup<T>(
  group: FilterGroup,
  item: T,
  spec: FilterEvalSpec<T>,
  resolvedActors: ResolvedActorResult,
  now: Date,
  opts: FilterTreeEvalOptions,
): boolean {
  const evalSub = (sub: FilterGroup['items'][number]): boolean => {
    if (sub.kind === 'rule') return evalRule(sub, item, spec, resolvedActors, now, opts);
    if (sub.items.length === 0) return true;
    return sub.logic === 'or'
      ? sub.items.some((r) => evalRule(r, item, spec, resolvedActors, now, opts))
      : sub.items.every((r) => evalRule(r, item, spec, resolvedActors, now, opts));
  };
  return group.logic === 'or' ? group.items.some(evalSub) : group.items.every(evalSub);
}

/** Проверяет, содержит ли значение правила `ActorToken` (для кастомных полей `user`/`users`/`department`). */
function hasActorTokenValue(value: unknown): boolean {
  return Array.isArray(value) ? value.some(isActorToken) : isActorToken(value);
}

type InternalEvalKind = FilterEvalFieldKind | 'actor_or_dept';

const ISO_DAY_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

function evalRule<T>(
  rule: FilterRule,
  item: T,
  spec: FilterEvalSpec<T>,
  resolvedActors: ResolvedActorResult,
  now: Date,
  opts: FilterTreeEvalOptions,
): boolean {
  const cfId = customFieldIdOfKey(rule.field);
  if (cfId !== null) {
    if (!spec.getCustomFields) {
      if (opts.tolerateUnknownCustomFields) return true;
      invalid(rule.field, 'custom_fields_not_supported');
    }
    const map = spec.getCustomFields(item);
    const val = map ? map[cfId] : undefined;
    // Для `cf.*` с `ActorToken` объединяем UUID пользователей и отделов (не пересекаются):
    // так `user`/`users` с токеном отдела (и смешанный массив) и `department` работают единообразно.
    const cfKind: InternalEvalKind = hasActorTokenValue(rule.value)
      ? 'actor_or_dept'
      : typeof val === 'string' && ISO_DATETIME_RE.test(val)
        ? 'date'
        : Array.isArray(val)
          ? 'array'
          : 'scalar';
    return evalValue(val, cfKind, rule, resolvedActors, now);
  }

  if (!Object.hasOwn(spec.fields, rule.field)) invalid(rule.field, 'unknown_field');
  const fieldSpec = spec.fields[rule.field]!;
  return evalValue(fieldSpec.get(item), fieldSpec.kind, rule, resolvedActors, now);
}

function evalValue(
  rawVal: unknown,
  kind: InternalEvalKind,
  rule: FilterRule,
  resolvedActors: ResolvedActorResult,
  now: Date,
): boolean {
  if (rule.op === 'empty') return isEmpty(rawVal);
  if (rule.op === 'not_empty') return !isEmpty(rawVal);

  const tz = companyTimeZone();

  if (kind === 'actor' || kind === 'department' || kind === 'actor_or_dept') {
    const ids =
      kind === 'actor_or_dept'
        ? new Set([
            ...expandActorIds(rule.value, resolvedActors, false),
            ...expandActorIds(rule.value, resolvedActors, true),
          ])
        : new Set(expandActorIds(rule.value, resolvedActors, kind === 'department'));
    const arr = Array.isArray(rawVal)
      ? rawVal.filter((x): x is string => typeof x === 'string')
      : typeof rawVal === 'string'
        ? [rawVal]
        : [];
    const hit = ids.size > 0 && arr.some((id) => ids.has(id));
    if (rule.op === 'eq' || rule.op === 'in') return hit;
    if (rule.op === 'ne' || rule.op === 'not_in') return !hit;
    invalid(rule.field, 'op_not_supported');
  }

  if (rule.op === 'date_relative') {
    if (isEmpty(rawVal)) return false;
    const range = resolveRelativeDateRange(rule.value as RelativeDateValue, now, tz);
    return matchDateInRange(rawVal, range.fromUtc.getTime(), range.toUtc.getTime());
  }

  if (rule.op === 'between') {
    if (isEmpty(rawVal)) return false;
    const b = rule.value as BetweenValue;
    if (isMoney(rawVal)) {
      const checkBound = (bound: unknown, cmp: 'min' | 'max'): boolean => {
        if (bound === undefined) return true;
        // Числовые границы из UI-фильтра сравниваются по `amount` без привязки к валюте (#1919).
        if (typeof bound === 'number' && Number.isFinite(bound)) {
          return cmp === 'min' ? rawVal.amount >= bound : rawVal.amount <= bound;
        }
        if (!isMoney(bound) || bound.currencyId !== rawVal.currencyId) return false;
        return cmp === 'min' ? rawVal.amount >= bound.amount : rawVal.amount <= bound.amount;
      };
      return checkBound(b.from, 'min') && checkBound(b.to, 'max');
    }
    if (typeof rawVal === 'number') {
      if (typeof b.from === 'number' && rawVal < b.from) return false;
      if (typeof b.to === 'number' && rawVal > b.to) return false;
      return true;
    }
    if (kind === 'date' || typeof b.from === 'string' || typeof b.to === 'string') {
      const ts = toTimestamp(rawVal, tz);
      if (ts === null) return false;
      if (typeof b.from === 'string') {
        const fromTs = /^\d{4}-\d{2}-\d{2}$/.test(b.from)
          ? companyDayRangeToUtc(b.from, b.from, tz).fromUtc.getTime()
          : Date.parse(b.from);
        if (ts < fromTs) return false;
      }
      if (typeof b.to === 'string') {
        if (/^\d{4}-\d{2}-\d{2}$/.test(b.to)) {
          if (ts >= companyDayRangeToUtc(b.to, b.to, tz).toUtc.getTime()) return false;
        } else if (ts > Date.parse(b.to)) {
          return false;
        }
      }
      return true;
    }
    return false;
  }

  if (rule.op === 'contains' || rule.op === 'not_contains') {
    const needle = String(rule.value ?? '').toLowerCase();
    const hit = typeof rawVal === 'string' && rawVal.toLowerCase().includes(needle);
    return rule.op === 'contains' ? hit : !hit;
  }

  if (rule.op === 'in' || rule.op === 'not_in') {
    const targets = Array.isArray(rule.value) ? rule.value.map(String) : [];
    const hit = Array.isArray(rawVal)
      ? rawVal.some((v) => targets.includes(String(v)))
      : !isEmpty(rawVal) && targets.includes(String(rawVal));
    return rule.op === 'in' ? hit : !hit;
  }

  if (rule.op === 'eq' || rule.op === 'ne') {
    const eq = matchEq(rawVal, rule.value, kind, tz);
    return rule.op === 'eq' ? eq : !eq;
  }

  // gt | gte | lt | lte
  if (isEmpty(rawVal)) return false;
  return matchOrder(rawVal, rule.value, rule.op, kind, tz);
}

function toTimestamp(val: unknown, tz: string): number | null {
  if (val instanceof Date) return val.getTime();
  if (typeof val !== 'string') return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(val)) return companyDayRangeToUtc(val, val, tz).fromUtc.getTime();
  const ms = Date.parse(val);
  return Number.isNaN(ms) ? null : ms;
}

function matchDateInRange(rawVal: unknown, fromMs: number, toMs: number): boolean {
  const ts = toTimestamp(rawVal, companyTimeZone());
  return ts !== null && ts >= fromMs && ts < toMs;
}

function matchEq(rawVal: unknown, target: unknown, kind: InternalEvalKind, tz: string): boolean {
  if (isEmpty(rawVal)) return false;
  if (isMoney(rawVal)) {
    if (isMoney(target)) {
      return rawVal.currencyId === target.currencyId && rawVal.amount === target.amount;
    }
    if (typeof target === 'number' && Number.isFinite(target)) return rawVal.amount === target;
    return false;
  }
  if (kind === 'date' && typeof target === 'string' && ISO_DAY_ONLY_RE.test(target)) {
    const r = companyDayRangeToUtc(target, target, tz);
    return matchDateInRange(rawVal, r.fromUtc.getTime(), r.toUtc.getTime());
  }
  if (Array.isArray(rawVal)) return rawVal.includes(target);
  return rawVal === target;
}

function matchOrder(
  rawVal: unknown,
  target: unknown,
  op: 'gt' | 'gte' | 'lt' | 'lte',
  kind: InternalEvalKind,
  tz: string,
): boolean {
  let a: number;
  let b: number;
  if (isMoney(rawVal) && isMoney(target)) {
    if (rawVal.currencyId !== target.currencyId) return false;
    a = rawVal.amount;
    b = target.amount;
  } else if (isMoney(rawVal) && typeof target === 'number' && Number.isFinite(target)) {
    // Числовое сравнение суммы `amount` из UI-фильтра в Контуре Б (#1919).
    a = rawVal.amount;
    b = target;
  } else if (typeof rawVal === 'number' && typeof target === 'number') {
    a = rawVal;
    b = target;
  } else if (kind === 'date' || (typeof rawVal === 'string' && typeof target === 'string')) {
    const ta = toTimestamp(rawVal, tz);
    if (ta === null) return false;
    // Календарный день `YYYY-MM-DD` сравниваем по границам суток компании (как в Контуре А).
    if (kind === 'date' && typeof target === 'string' && ISO_DAY_ONLY_RE.test(target)) {
      const r = companyDayRangeToUtc(target, target, tz);
      if (op === 'lte') return ta < r.toUtc.getTime();
      if (op === 'gt') return ta >= r.toUtc.getTime();
      if (op === 'lt') return ta < r.fromUtc.getTime();
      return ta >= r.fromUtc.getTime();
    }
    const tb = toTimestamp(target, tz);
    if (tb === null) return false;
    a = ta;
    b = tb;
  } else {
    return false;
  }
  if (op === 'gt') return a > b;
  if (op === 'gte') return a >= b;
  if (op === 'lt') return a < b;
  return a <= b;
}
