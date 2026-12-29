import { isActorToken, type FilterGroup, type FilterRule } from './filter-query.schemas.js';

/** Системные поля-акторы задач, выбор «чужих» субъектов в которых расширяет охват до «Все доступные» (#1962). */
export const TASK_ACTOR_FILTER_FIELDS: ReadonlySet<string> = new Set([
  'assignee',
  'creator',
  'coexecutor',
  'observer',
  'decidedBy',
  'awaiting',
]);

/** Проверяет, указывает ли одно значение правила на другого сотрудника, отдел или роль. */
function isOtherActorValue(val: unknown, currentUserId?: string | null): boolean {
  if (isActorToken(val)) {
    if (val.kind === 'me') return false;
    if (val.kind === 'user') return !currentUserId || val.id !== currentUserId;
    return true;
  }
  if (typeof val === 'string' && val.length > 0) {
    if (val === 'me') return false;
    return !currentUserId || val !== currentUserId;
  }
  return false;
}

/** Проверяет, отбирает ли правило задачи по другому сотруднику, отделу или роли. */
function ruleTargetsOtherActors(rule: FilterRule, currentUserId?: string | null): boolean {
  if (!TASK_ACTOR_FILTER_FIELDS.has(rule.field)) return false;
  if (rule.op !== 'eq' && rule.op !== 'in') return false;
  const values = Array.isArray(rule.value) ? rule.value : [rule.value];
  return values.some((v) => isOtherActorValue(v, currentUserId));
}

/**
 * Определяет, содержит ли дерево условий `FilterGroup` положительный отбор
 * по другим сотрудникам, отделам или ролям (не только по текущему пользователю).
 * Используется экраном «Задачи» для авто-расширения режима «Все мои» → «Все доступные» (#1962).
 */
export function filterTreeTargetsOtherActors(
  tree: FilterGroup | null | undefined,
  currentUserId?: string | null,
): boolean {
  if (!tree || tree.items.length === 0) return false;
  for (const item of tree.items) {
    if (item.kind === 'rule') {
      if (ruleTargetsOtherActors(item, currentUserId)) return true;
    } else if (item.items.some((r) => ruleTargetsOtherActors(r, currentUserId))) {
      return true;
    }
  }
  return false;
}
