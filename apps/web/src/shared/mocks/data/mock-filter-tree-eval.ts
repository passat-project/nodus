import {
  customFieldIdOfKey,
  isActorToken,
  isCustomFieldValueFilled,
  resolveRelativeDateRange,
  type ActorToken,
  type BetweenValue,
  type CustomFieldValues,
  type FilterGroup,
  type FilterRule,
  type RelativeDateValue,
} from '@nodus/contracts';

import { getMockActor } from '../mock-actor.js';
import { demoFieldById } from './custom-fields.js';
import { demoParticipantRowsOf } from './projects.js';
import { listItemOf, projectCustomFieldsOf, visibleProjectRows } from './project-views.js';
import { demoUserListItems } from './users.js';

export { previewMockFilterCount } from './mock-filter-preview.js';

/**
 * Универсальный вычислитель `FilterGroup` (`filterTree`, #1319/#1749) для MSW-моков:
 * используется в `GET /projects?filterTree=...`, `POST /custom-fields/filter-preview`
 * и валидации новых значений ссылочных атрибутов.
 */

/** Превращает `ActorToken` или массив токенов/ID в множество строковых ID для демо-мира. */
function expandMockActorIds(raw: unknown, actorId: string): string[] {
  const items = Array.isArray(raw) ? raw : [raw];
  const ids = new Set<string>();
  for (const item of items) {
    if (typeof item === 'string') {
      ids.add(item);
      continue;
    }
    if (!isActorToken(item)) continue;
    const token: ActorToken = item;
    if (token.kind === 'me') {
      ids.add(actorId);
    } else if (token.kind === 'user') {
      ids.add(token.id);
    } else if (token.kind === 'department') {
      ids.add(token.id);
      for (const user of demoUserListItems) {
        if (user.status === 'active' && user.departmentId === token.id) ids.add(user.id);
      }
    } else if (token.kind === 'department_head') {
      for (const user of demoUserListItems) {
        if (user.status === 'active' && user.departmentId === token.id) ids.add(user.id);
      }
    } else if (token.kind === 'role') {
      for (const user of demoUserListItems) {
        if (user.status === 'active') ids.add(user.id);
      }
    }
  }
  return [...ids];
}

/** Оценивает одно правило-лист против значения поля записи. */
function matchRuleValue(rawVal: unknown, rule: FilterRule, actorId: string): boolean {
  const filled = isCustomFieldValueFilled(rawVal) || rawVal === false;
  if (rule.op === 'empty') return !filled;
  if (rule.op === 'not_empty') return filled;

  const listVal = Array.isArray(rawVal)
    ? rawVal.map((v) => String(v))
    : rawVal === null || rawVal === undefined
      ? []
      : [String(rawVal)];

  if (rule.op === 'contains' || rule.op === 'not_contains') {
    const needle = typeof rule.value === 'string' ? rule.value.toLowerCase() : '';
    const hit = filled && listVal.some((v) => v.toLowerCase().includes(needle));
    return rule.op === 'contains' ? hit : !hit;
  }

  if (rule.op === 'in' || rule.op === 'not_in') {
    const allowed = expandMockActorIds(rule.value, actorId);
    if (allowed.length === 0) return rule.op === 'not_in';
    const hit = listVal.some((v) => allowed.includes(v));
    return rule.op === 'in' ? hit : !hit;
  }

  if (rule.op === 'eq' || rule.op === 'ne') {
    if (typeof rule.value === 'boolean') {
      const boolVal = typeof rawVal === 'boolean' ? rawVal : rawVal === 'true';
      const hit = boolVal === rule.value;
      return rule.op === 'eq' ? hit : !hit;
    }
    if (isActorToken(rule.value)) {
      const allowed = expandMockActorIds(rule.value, actorId);
      const hit = listVal.some((v) => allowed.includes(v));
      return rule.op === 'eq' ? hit : !hit;
    }
    const target = String(rule.value);
    const hit = listVal.includes(target);
    return rule.op === 'eq' ? hit : !hit;
  }

  if (rule.op === 'date_relative') {
    if (!filled) return false;
    const range = resolveRelativeDateRange(
      rule.value as RelativeDateValue,
      new Date(),
      'Europe/Minsk',
    );
    const day = String(rawVal).slice(0, 10);
    return day >= range.fromDay && day <= range.toDay;
  }

  if (rule.op === 'between') {
    if (!filled) return false;
    const b = rule.value as BetweenValue;
    const val =
      typeof rawVal === 'object' && rawVal !== null && 'amount' in rawVal
        ? Number((rawVal as { amount: number }).amount)
        : rawVal;
    const from = b.from;
    const to = b.to;
    if (typeof val === 'number') {
      const lo = typeof from === 'number' ? val >= from : true;
      const hi = typeof to === 'number' ? val <= to : true;
      return lo && hi;
    }
    const str = String(val);
    const lo = from !== undefined ? str >= String(from) : true;
    const hi = to !== undefined ? str <= String(to) : true;
    return lo && hi;
  }

  if (!filled) return false;
  const numVal = typeof rawVal === 'number' ? rawVal : Number(rawVal);
  const numTarget = typeof rule.value === 'number' ? rule.value : Number(rule.value);
  if (!Number.isNaN(numVal) && !Number.isNaN(numTarget) && typeof rule.value === 'number') {
    if (rule.op === 'gt') return numVal > numTarget;
    if (rule.op === 'gte') return numVal >= numTarget;
    if (rule.op === 'lt') return numVal < numTarget;
    if (rule.op === 'lte') return numVal <= numTarget;
  }
  const sVal = String(rawVal);
  const sTarget = String(rule.value);
  if (rule.op === 'gt') return sVal > sTarget;
  if (rule.op === 'gte') return sVal >= sTarget;
  if (rule.op === 'lt') return sVal < sTarget;
  if (rule.op === 'lte') return sVal <= sTarget;
  return true;
}

/** Оценивает `FilterGroup` против произвольного объекта через селектор полей `getField`. */
export function evalMockFilterTree(
  tree: FilterGroup | null | undefined,
  getField: (field: string) => unknown,
  actorId: string,
): boolean {
  if (!tree || tree.items.length === 0) return true;
  const evalRule = (rule: FilterRule): boolean => {
    const cfId = customFieldIdOfKey(rule.field);
    // Удалённый кастомный атрибут в сохранённом фильтре безопасно игнорируется (#1749).
    if (cfId !== null && !demoFieldById(cfId)) return true;
    return matchRuleValue(getField(rule.field), rule, actorId);
  };
  const evalItem = (item: FilterGroup['items'][number]): boolean => {
    if (item.kind === 'rule') return evalRule(item);
    if (item.items.length === 0) return true;
    return item.logic === 'and' ? item.items.every(evalRule) : item.items.some(evalRule);
  };
  return tree.logic === 'and' ? tree.items.every(evalItem) : tree.items.some(evalItem);
}

/** Проверяет, содержит ли дерево правило по конкретному системному полю (напр. `archived`). */
export function mockTreeHasField(tree: FilterGroup | null | undefined, field: string): boolean {
  if (!tree) return false;
  return tree.items.some((item) =>
    item.kind === 'rule' ? item.field === field : item.items.some((r) => r.field === field),
  );
}

/** Собирает предупреждения о ссылках на удалённые кастомные атрибуты в `filterTree` (#1749). */
export function collectFilterTreeWarnings(tree: FilterGroup | null | undefined): string[] {
  if (!tree) return [];
  const missing = new Set<string>();
  const check = (rule: FilterRule) => {
    const cfId = customFieldIdOfKey(rule.field);
    if (cfId !== null && !demoFieldById(cfId)) missing.add(cfId);
  };
  for (const item of tree.items) {
    if (item.kind === 'rule') check(item);
    else item.items.forEach(check);
  }
  return missing.size > 0 ? ['deleted_custom_field'] : [];
}

/** Читает системное или кастомное поле проекта для `evalMockFilterTree`. */
export function projectFieldGetter(
  projectId: string,
  row: ReturnType<typeof visibleProjectRows>[number],
  actor: ReturnType<typeof getMockActor>,
): (field: string) => unknown {
  const item = listItemOf(row, actor);
  const cfs: CustomFieldValues = projectCustomFieldsOf(row);
  const participants = demoParticipantRowsOf(projectId).map((p) => p.userId);
  return (field: string) => {
    const cfId = customFieldIdOfKey(field);
    if (cfId !== null) return cfs[cfId];
    switch (field) {
      case 'code':
        return row.code;
      case 'name':
        return row.name;
      case 'type':
        return row.typeId;
      case 'stage':
        return item.stage.id;
      case 'portfolio':
        return row.portfolioId;
      case 'archived':
        return row.archivedAt !== null;
      case 'manager':
        return row.managerId;
      case 'participant':
        return participants;
      case 'createdAt':
        return row.createdAt;
      default:
        return undefined;
    }
  };
}
