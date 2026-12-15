import {
  BUILTIN_TASK_RECENT_14D_TREE,
  FILTER_LIMITS,
  isActorToken,
  normalizeFilterTree,
  utf8ByteLength,
  type ActorToken,
  type FilterGroup,
  type FilterRule,
  type FilterSubGroup,
  type RelativeDateValue,
} from '@nodus/contracts';

import {
  isActiveFilter,
  isFilterConditionValue,
  type DateRangeValue,
  type FilterConditionValue,
  type FilterFieldDef,
  type FilterState,
  type NumberRangeValue,
} from './list-filters.js';

/**
 * Кодек двустороннего преобразования между плоским состоянием строк быстрого поповера
 * (`FilterState`) и серверным AST-деревом `FilterGroup` (#1319).
 *
 * Гарантирует:
 * - «Открытые + завершённые за N дней» (`closedSlice`) кодируется в каноническое
 *   OR-дерево `BUILTIN_TASK_RECENT_14D_TREE` (с настраиваемым `days`).
 * - При переходе из быстрого поповера в «Расширенный фильтр» и обратно правила не теряются.
 * - Проверка `isFilterTreeWithinUrlLimit` защищает GET-запросы от 414 URI Too Long (≤ 4 096 UTF-8 байт).
 */

/** Виртуальный ключ поля среза завершённых задач в быстром поповере Задач. */
export const CLOSED_SLICE_FIELD_ID = 'closedSlice';

/** Проверяет, содержит ли дерево сложную логику (корневое `OR` или вложенные группы),
 *  кроме стандартного среза завершённых `closedSlice`. */
export function isComplexFilterTree(tree: FilterGroup | null | undefined): boolean {
  const norm = normalizeFilterTree(tree);
  if (!norm) return false;
  if (extractClosedSliceDays(norm) !== null) return false;
  if (norm.logic === 'or') return true;
  return norm.items.some((item) => item.kind === 'group');
}

/** Извлекает число дней `N`, если дерево представляет собой ровно срез «Открытые + завершённые за N дн.». */
export function extractClosedSliceDays(tree: FilterGroup | null | undefined): number | null {
  if (!tree || tree.logic !== 'or' || tree.items.length !== 2) return null;
  const [first, second] = tree.items;
  if (
    first?.kind === 'rule' &&
    first.field === 'systemState' &&
    first.op === 'ne' &&
    first.value === 'closed' &&
    second?.kind === 'group' &&
    second.logic === 'and' &&
    second.items.length === 2
  ) {
    const closedRule = second.items.find(
      (r) => r.field === 'systemState' && r.op === 'eq' && r.value === 'closed',
    );
    const dateRule = second.items.find(
      (r) => r.field === 'completedAt' && r.op === 'date_relative',
    );
    const val = dateRule?.value as RelativeDateValue | undefined;
    if (closedRule && val?.preset === 'last_n_days' && typeof val.days === 'number') {
      return val.days;
    }
  }
  return null;
}

/** Строит дерево условий «Открытые + завершённые за N дней» (`recent_14d` при `days = 14`). */
export function buildClosedSliceTree(days: number): FilterGroup {
  if (days === 14) return BUILTIN_TASK_RECENT_14D_TREE;
  return {
    kind: 'group',
    logic: 'or',
    items: [
      { kind: 'rule', field: 'systemState', op: 'ne', value: 'closed' },
      {
        kind: 'group',
        logic: 'and',
        items: [
          { kind: 'rule', field: 'systemState', op: 'eq', value: 'closed' },
          {
            kind: 'rule',
            field: 'completedAt',
            op: 'date_relative',
            value: { preset: 'last_n_days', days },
          },
        ],
      },
    ],
  };
}

/** Конвертирует активные строки `FilterState` быстрого поповера в серверное дерево `FilterGroup`. */
export function filterStateToFilterTree<T>(
  state: FilterState,
  defs: readonly FilterFieldDef<T>[],
  options: {
    /** Исключить локальные/клиентские ключи, которые уходят отдельными query-параметрами (напр. `scope`). */
    excludeFieldIds?: ReadonlySet<string>;
    /** Переименование ключа UI → ключ `FilterSqlSpec` (например, `assigneeId` → `assignee`). */
    fieldKeyMap?: Readonly<Record<string, string>>;
    /** Включать ли поля `type: 'toggle'` (для сохранения вида `SavedView` в Календаре). */
    includeToggles?: boolean;
  } = {},
): FilterGroup | null {
  const defsById = new Map(defs.map((d) => [d.id, d]));
  const items: Array<FilterRule | FilterSubGroup> = [];
  let closedSliceTree: FilterGroup | null = null;

  for (const [rawId, val] of Object.entries(state)) {
    if (!isActiveFilter(val)) continue;
    if (options.excludeFieldIds?.has(rawId)) continue;

    if (rawId === CLOSED_SLICE_FIELD_ID) {
      const days = typeof val === 'string' ? Number(val) : 14;
      if (Number.isInteger(days) && days >= 1 && days <= 365) {
        closedSliceTree = buildClosedSliceTree(days);
      }
      continue;
    }

    const def = defsById.get(rawId);
    if (def?.type === 'toggle') {
      if (options.includeToggles && typeof val === 'string') {
        const field = options.fieldKeyMap?.[rawId] ?? rawId;
        items.push({ kind: 'rule', field, op: 'eq', value: val });
      }
      continue; // В обычном HTTP-запросе слои календаря передаются своими query-параметрами.
    }
    const field = options.fieldKeyMap?.[rawId] ?? rawId;

    const rule = fieldValueToRule(field, val, def?.type, def?.booleanValue);
    if (rule) items.push(rule);
  }

  if (items.length === 0) return closedSliceTree;
  if (!closedSliceTree) return { kind: 'group', logic: 'and', items };
  // Если кроме среза завершённых есть другие правила, корень — AND; вложенную OR-часть
  // закрытых задач нельзя вкладывать на 3-й уровень, поэтому для комбинированного случая
  // передаём срез через второе дерево `[closedSliceTree, mainTree]` (или `viewId` + `filterTree`).
  return { kind: 'group', logic: 'and', items };
}

/** Возвращает массив деревьев `[extraClosedSlice?, mainTree?]` без превышения глубины 2. */
export function splitClosedSliceAndMainTree<T>(
  state: FilterState,
  defs: readonly FilterFieldDef<T>[],
  options: {
    excludeFieldIds?: ReadonlySet<string>;
    fieldKeyMap?: Readonly<Record<string, string>>;
  } = {},
): { closedSliceDays: number | null; mainTree: FilterGroup | null } {
  const rawClosed = state[CLOSED_SLICE_FIELD_ID];
  const closedSliceDays =
    typeof rawClosed === 'string' && /^\d+$/.test(rawClosed) ? Number(rawClosed) : null;
  const withoutClosed: FilterState = { ...state };
  delete withoutClosed[CLOSED_SLICE_FIELD_ID];
  const mainTree = filterStateToFilterTree(withoutClosed, defs, options);
  return { closedSliceDays, mainTree };
}

/** Приводит строковое `'true'`/`'false'` к `boolean` для булевых полей сервера. */
function coerceBool(value: unknown): unknown {
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (Array.isArray(value))
    return value.map((v) => (v === 'true' ? true : v === 'false' ? false : v));
  return value;
}

/** Преобразует одно значение поля в `FilterRule`. */
function fieldValueToRule(
  field: string,
  val: FilterState[string],
  fieldType?: FilterFieldDef<unknown>['type'],
  booleanValue?: boolean,
): FilterRule | null {
  if (val === undefined) return null;
  if (isFilterConditionValue(val)) {
    if (val.op === 'empty' || val.op === 'not_empty') {
      return { kind: 'rule', field, op: val.op };
    }
    if (val.value === undefined) return null;
    if (val.op === 'between') {
      const r = val.value as DateRangeValue | NumberRangeValue;
      if (r.from === undefined && r.to === undefined) return null;
      return {
        kind: 'rule',
        field,
        op: 'between',
        value: {
          ...(r.from !== undefined ? { from: r.from } : {}),
          ...(r.to !== undefined ? { to: r.to } : {}),
        },
      };
    }
    const rawVal = booleanValue ? coerceBool(val.value) : val.value;
    return { kind: 'rule', field, op: val.op, value: rawVal as FilterRule['value'] };
  }
  if (typeof val === 'string') {
    if (booleanValue && (val === 'true' || val === 'false')) {
      return { kind: 'rule', field, op: 'eq', value: val === 'true' };
    }
    if (fieldType === 'text') return { kind: 'rule', field, op: 'contains', value: val };
    if (fieldType === 'person') {
      const token: ActorToken = val === 'me' ? { kind: 'me' } : { kind: 'user', id: val };
      return { kind: 'rule', field, op: 'eq', value: token };
    }
    return { kind: 'rule', field, op: 'eq', value: val };
  }
  if (typeof val === 'object') {
    const r = val as DateRangeValue | NumberRangeValue;
    if (r.from === undefined && r.to === undefined) return null;
    return {
      kind: 'rule',
      field,
      op: 'between',
      value: {
        ...(r.from !== undefined ? { from: r.from } : {}),
        ...(r.to !== undefined ? { to: r.to } : {}),
      },
    };
  }
  return null;
}

/** Обратная конвертация простого AND-дерева (или `recent_14d`) в `FilterState` для строк поповера. */
export function filterTreeToFilterState(
  tree: FilterGroup | null | undefined,
  reverseKeyMap?: Readonly<Record<string, string>>,
): FilterState {
  const norm = normalizeFilterTree(tree);
  if (!norm) return {};
  const sliceDays = extractClosedSliceDays(norm);
  if (sliceDays !== null) {
    return { [CLOSED_SLICE_FIELD_ID]: String(sliceDays) };
  }
  if (norm.logic !== 'and') return {};

  const out: FilterState = {};
  for (const item of norm.items) {
    if (item.kind !== 'rule') continue;
    const uiKey = reverseKeyMap?.[item.field] ?? item.field;
    const uiValue =
      typeof item.value === 'boolean'
        ? String(item.value)
        : (item.value as FilterConditionValue['value']);
    const cond: FilterConditionValue = {
      __cond: true,
      op: item.op,
      ...(item.value !== undefined ? { value: uiValue } : {}),
    };
    // Если простое eq на строку/булево или user-токен — оставляем каноничное значение для поповера.
    if (item.op === 'eq' && (typeof item.value === 'string' || typeof item.value === 'boolean')) {
      out[uiKey] = String(item.value);
    } else if (item.op === 'eq' && isActorToken(item.value)) {
      out[uiKey] = { __cond: true, op: 'in', value: [item.value] };
    } else {
      out[uiKey] = cond;
    }
  }
  return out;
}

/** Проверяет, помещается ли сериализованное дерево `FilterGroup` в лимит GET URL (`4 096` UTF-8 байт). */
export function isFilterTreeWithinUrlLimit(tree: FilterGroup | null | undefined): boolean {
  if (!tree) return true;
  return utf8ByteLength(JSON.stringify(tree)) <= FILTER_LIMITS.maxQueryBytes;
}
