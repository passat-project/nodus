import type { FilterGroup } from '@nodus/contracts';

import { buildClosedSliceTree } from '../../../shared/views/filter-tree-codec.js';

/**
 * Убирает простое верхнеуровневое правило `type eq <typeId>` из дерева фильтра
 * при запросе счётчиков для переключателя «Все типы ▾» (#1689).
 *
 * Когда пользователь выбрал один тип кнопкой `TaskTypePicker`, правило `type eq <typeId>`
 * попадает в общее серверное дерево `filterTree` (потому что поле `type` доступно и в
 * конструкторе фильтров). Если передать его в запрос `allTypeStages`, все остальные
 * типы получат счётчик `0` и исчезнут из выпадающего списка. Сложные деревья (`OR` или
 * вложенные группы), а также правила `ne`/`in`/`not_in` не затрагиваются — они честно
 * сужают список типов под активный расширенный фильтр.
 */
export function stripSimpleTypeEqRule(
  tree: FilterGroup | null,
  typeId: string | undefined,
): FilterGroup | null {
  if (!tree || !typeId) return tree;
  if (tree.logic !== 'and') return tree;
  if (tree.items.some((item) => item.kind === 'group')) return tree;
  const remaining = tree.items.filter(
    (item) =>
      !(item.kind === 'rule' && item.field === 'type' && item.op === 'eq' && item.value === typeId),
  );
  if (remaining.length === tree.items.length) return tree;
  return remaining.length === 0 ? null : { ...tree, items: remaining };
}

/**
 * Вычисляет параметры запроса `allTypeStages` для счётчиков переключателя «Все типы ▾» (#1689):
 * 1. При простом выборе типа (`!hasComplexTree && filterTypeId`) снимает правило `type eq <filterTypeId>`.
 * 2. Если правило было снято из `filterTree`, сбрасывает `viewId`, чтобы сервер не вернул
 *    `t.type_id = <id>` обратно через `AND` с `viewTree` сохранённого вида.
 * 3. Если после снятия `filterTree` стал `null`, но задан `closedSliceDays`, нормализует срез
 *    в `buildClosedSliceTree(closedSliceDays)` с `recentClosedDays: undefined` — так `queryKey`
 *    точно совпадает с режимом «Все типы» и не дублирует запрос `GET /tasks/stages`.
 */
export function resolveAllTypesStagesParams(params: {
  filterTree: FilterGroup | null;
  viewId: string | undefined;
  closedSliceDays: number | null;
  filterTypeId: string | undefined;
  hasComplexTree: boolean;
}): {
  filterTree: FilterGroup | null;
  viewId: string | undefined;
  recentClosedDays: number | undefined;
} {
  const { filterTree, viewId, closedSliceDays, filterTypeId, hasComplexTree } = params;
  const stripped = hasComplexTree ? filterTree : stripSimpleTypeEqRule(filterTree, filterTypeId);
  const nextViewId = stripped !== filterTree ? undefined : viewId;
  if (!hasComplexTree && stripped === null && closedSliceDays) {
    return {
      filterTree: buildClosedSliceTree(closedSliceDays),
      viewId: nextViewId,
      recentClosedDays: undefined,
    };
  }
  return {
    filterTree: stripped,
    viewId: nextViewId,
    recentClosedDays: closedSliceDays ?? undefined,
  };
}
