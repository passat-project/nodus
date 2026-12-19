import type { FilterGroup } from '@nodus/contracts';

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
