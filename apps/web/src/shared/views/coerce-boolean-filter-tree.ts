import type { FilterGroup, FilterRule } from '@nodus/contracts';

/**
 * Приводит строковые значения `'true'` / `'false'` для булевых полей к настоящим
 * `boolean` в дереве `FilterGroup` перед отправкой на сервер (#1319).
 */
export function coerceBooleanFilterTree(
  tree: FilterGroup | null | undefined,
  booleanFields: ReadonlySet<string>,
): FilterGroup | null {
  if (!tree) return null;
  const mapRule = (rule: FilterRule): FilterRule => {
    if (!booleanFields.has(rule.field)) return rule;
    if (rule.value === 'true') return { ...rule, value: true };
    if (rule.value === 'false') return { ...rule, value: false };
    return rule;
  };
  return {
    ...tree,
    items: tree.items.map((item) =>
      item.kind === 'rule' ? mapRule(item) : { ...item, items: item.items.map(mapRule) },
    ),
  };
}

/** Проверяет, встречается ли в дереве правило для указанного поля со значением `true`. */
export function hasBooleanTrueRule(tree: FilterGroup | null | undefined, field: string): boolean {
  if (!tree) return false;
  for (const item of tree.items) {
    if (item.kind === 'rule') {
      if (item.field === field && (item.value === true || item.value === 'true')) return true;
    } else if (
      item.items.some((r) => r.field === field && (r.value === true || r.value === 'true'))
    ) {
      return true;
    }
  }
  return false;
}
