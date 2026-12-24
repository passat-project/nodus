import type { FilterGroup, FilterRule } from '@nodus/contracts';

/** Проверяет, задано ли осмысленное значение для одного правила расширенного фильтра. */
export function isCompleteFilterRule(rule: FilterRule): boolean {
  if (!rule.field || rule.field.trim().length === 0) return false;
  if (rule.op === 'empty' || rule.op === 'not_empty') return true;
  const val = rule.value;
  if (val === undefined || val === null) return false;
  if (rule.op === 'in' || rule.op === 'not_in') {
    return Array.isArray(val) && val.length > 0;
  }
  if (rule.op === 'between') {
    if (typeof val !== 'object' || Array.isArray(val)) return false;
    const range = val as { from?: unknown; to?: unknown };
    const hasFrom = range.from !== undefined && range.from !== null && range.from !== '';
    const hasTo = range.to !== undefined && range.to !== null && range.to !== '';
    return hasFrom || hasTo;
  }
  if (rule.op === 'date_relative') {
    if (typeof val !== 'object' || Array.isArray(val)) return false;
    const rel = val as { preset?: unknown; days?: unknown };
    if (typeof rel.preset !== 'string' || rel.preset.length === 0) return false;
    if (rel.preset === 'last_n_days' || rel.preset === 'next_n_days') {
      return typeof rel.days === 'number' && Number.isFinite(rel.days) && rel.days > 0;
    }
    return true;
  }
  if (typeof val === 'string') return val.trim().length > 0;
  return true;
}

/**
 * Очищает двухуровневое дерево расширенного фильтра от незаполненных правил
 * и опустевших подгрупп перед применением или сохранением на сервер.
 */
export function sanitizeFilterTree(group: FilterGroup): FilterGroup {
  const cleaned: FilterGroup['items'] = [];
  for (const item of group.items) {
    if (item.kind === 'group') {
      const subItems = item.items.filter(isCompleteFilterRule);
      if (subItems.length > 0) cleaned.push({ ...item, items: subItems });
    } else if (isCompleteFilterRule(item)) {
      cleaned.push(item);
    }
  }
  return { ...group, items: cleaned };
}
