import {
  customFieldIdOfKey,
  type AuthUser,
  type CustomFieldRef,
  type CustomFieldValues,
  type FilterGroup,
  type ListFilter,
} from '@nodus/contracts';

import type { ListCfDef } from './list-ext-sql.js';

/** Ссылочные типы `cf.*` (кроме `project`, который маскируется через `hiddenProjectIds`). */
export type CheckedRefFieldType = 'task' | 'letter' | 'node' | 'registry_row';

const CHECKED_REF_TYPES = new Set<string>(['task', 'letter', 'node', 'registry_row']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Карта разрешённых (видимых актёру) UUID по типу ссылочного `cf.*`. */
export type VisibleRefIdsByType = Readonly<
  Partial<Record<CheckedRefFieldType, ReadonlySet<string>>>
>;

/** Минимальный интерфейс порта гидратации ссылок (совместим с `CustomFieldRegistry`). */
interface RefsManyProvider {
  refsMany(valuesList: readonly CustomFieldValues[], actor: AuthUser): Promise<CustomFieldRef[]>;
}

/** Извлекает строковые UUID из значения правила/предиката (в нижнем регистре). */
function collectUuids(value: unknown, bucket: Set<string>): void {
  if (typeof value === 'string') {
    if (UUID_RE.test(value)) bucket.add(value.toLowerCase());
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === 'string' && UUID_RE.test(item)) bucket.add(item.toLowerCase());
    }
  }
}

/** Рекурсивно собирает UUID-значения ссылочных `cf.*` из дерева `FilterGroup`. */
function collectFromFilterGroup(
  group: FilterGroup,
  defs: ReadonlyMap<string, ListCfDef>,
  byField: Map<string, Set<string>>,
): void {
  for (const item of group.items) {
    if (item.kind === 'group') {
      collectFromFilterGroup(item, defs, byField);
      continue;
    }
    const cfId = customFieldIdOfKey(item.field);
    if (cfId === null) continue;
    const def = defs.get(cfId);
    if (!def || !CHECKED_REF_TYPES.has(def.type)) continue;
    const set = byField.get(cfId) ?? new Set<string>();
    collectUuids(item.value, set);
    if (set.size > 0) byField.set(cfId, set);
  }
}

/**
 * Проверяет видимость ссылочных UUID (`task`, `letter`, `node`, `registry_row`)
 * из `ListFilter` и `FilterGroup[]` через порт `refsMany` ДО генерации SQL.
 * Если ссылочных UUID в фильтрах нет — возвращает `{}` без единого запроса к БД.
 */
export async function resolveVisibleRefIdsForFilters(
  customFields: RefsManyProvider | undefined,
  defs: ReadonlyMap<string, ListCfDef>,
  actor: AuthUser,
  filter: ListFilter,
  filterTrees: readonly (FilterGroup | null | undefined)[] = [],
): Promise<VisibleRefIdsByType> {
  const byField = new Map<string, Set<string>>();
  for (const predicate of filter) {
    if (predicate.kind !== 'field') continue;
    const cfId = customFieldIdOfKey(predicate.field);
    if (cfId === null) continue;
    const def = defs.get(cfId);
    if (!def || !CHECKED_REF_TYPES.has(def.type)) continue;
    const set = byField.get(cfId) ?? new Set<string>();
    collectUuids(predicate.value, set);
    if (set.size > 0) byField.set(cfId, set);
  }
  for (const tree of filterTrees) {
    if (tree) collectFromFilterGroup(tree, defs, byField);
  }
  if (byField.size === 0) return {};

  // Инициализируем пустые множества только для затронутых типов (fail-closed при сбое/отсутствии порта).
  const result: Partial<Record<CheckedRefFieldType, Set<string>>> = {};
  const probeValues: CustomFieldValues = {};
  for (const [fieldId, ids] of byField) {
    const def = defs.get(fieldId);
    if (!def) continue;
    const refType = def.type as CheckedRefFieldType;
    result[refType] ??= new Set<string>();
    probeValues[fieldId] = [...ids];
  }
  if (!customFields || typeof customFields.refsMany !== 'function') {
    return result;
  }
  const refs = await customFields.refsMany([probeValues], actor);
  for (const ref of refs) {
    if (ref.name === null) continue;
    if (CHECKED_REF_TYPES.has(ref.kind)) {
      const bucket = result[ref.kind as CheckedRefFieldType];
      if (bucket) bucket.add(ref.id);
    }
  }
  return result;
}
