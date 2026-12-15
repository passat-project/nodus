import {
  BUILTIN_TASK_RECENT_14D_ID,
  effectiveFilterTree,
  systemBuiltinDefaultForViewKey,
  type FilterGroup,
  type FilterWorkspaceResponse,
} from '@nodus/contracts';

import {
  CLOSED_SLICE_FIELD_ID,
  filterStateToFilterTree,
  filterTreeToFilterState,
  isFilterTreeWithinUrlLimit,
  splitClosedSliceAndMainTree,
} from './filter-tree-codec.js';
import type { FilterFieldDef, FilterState } from './list-filters.js';
import { filterWorkspaceStorageKey } from './list-filters-storage.js';
import type { FilterPreset } from './use-list-toolbar.js';

/** Читает read-through кэш v2 `GET /views/workspace` для мгновенного первичного рендера. */
export function readCachedWorkspace(
  userId: string | null,
  scopeKey: string,
): FilterWorkspaceResponse | undefined {
  try {
    const raw = localStorage.getItem(filterWorkspaceStorageKey(userId, scopeKey));
    if (!raw) return undefined;
    return JSON.parse(raw) as FilterWorkspaceResponse;
  } catch {
    return undefined;
  }
}

/** Сохраняет ответ `GET /views/workspace` в read-through кэш v2. */
export function writeCachedWorkspace(
  userId: string | null,
  scopeKey: string,
  data: FilterWorkspaceResponse,
): void {
  try {
    localStorage.setItem(filterWorkspaceStorageKey(userId, scopeKey), JSON.stringify(data));
  } catch {
    // Приватный режим или квота — кэш просто пропускается.
  }
}

/** Вычисляет стартовое состояние `FilterState` из кэша v2 или системного дефолта (14 дн. для Задач). */
export function computeInitialFilterState(
  cachedInitial: FilterWorkspaceResponse | undefined,
  viewKey: string,
  builtinPresets: readonly FilterPreset[],
  reverseKeyMap?: Readonly<Record<string, string>>,
): FilterState {
  const pin = cachedInitial?.effectivePin;
  if (pin?.kind === 'builtin') {
    if (pin.builtinId === BUILTIN_TASK_RECENT_14D_ID) {
      return { [CLOSED_SLICE_FIELD_ID]: '14' };
    }
    const preset = builtinPresets.find((p) => p.id === pin.builtinId);
    return preset ? { ...preset.state } : {};
  }
  if (pin?.kind === 'view') {
    const v = cachedInitial?.views.find((item) => item.id === pin.viewId);
    if (v) return filterTreeToFilterState(effectiveFilterTree(v), reverseKeyMap);
  }
  const sysBuiltin = systemBuiltinDefaultForViewKey(viewKey);
  if (sysBuiltin === BUILTIN_TASK_RECENT_14D_ID && !cachedInitial) {
    return { [CLOSED_SLICE_FIELD_ID]: '14' };
  }
  return {};
}

/** Формирует серверный пакет фильтрации (`filterTree`, `viewId`, `closedSliceDays`, `exceedsUrlLimit`). */
export function computeServerFilterState<T>(params: {
  advancedTree: FilterGroup | null;
  activeViewId: string | null;
  filters: FilterState;
  defs: readonly FilterFieldDef<T>[];
  excludeFromServerTree?: ReadonlySet<string>;
  fieldKeyMap?: Readonly<Record<string, string>>;
  /** Включать ли поля `type: 'toggle'` в `fullTree` при сохранении вида (слои Календаря). */
  includeTogglesInSave?: boolean;
}) {
  const {
    advancedTree,
    activeViewId,
    filters,
    defs,
    excludeFromServerTree,
    fieldKeyMap,
    includeTogglesInSave,
  } = params;
  if (advancedTree) {
    const withinUrl = isFilterTreeWithinUrlLimit(advancedTree);
    return {
      filterTree: withinUrl ? advancedTree : null,
      fullTree: advancedTree,
      viewId: activeViewId ?? undefined,
      closedSliceDays: null as number | null,
      exceedsUrlLimit: !withinUrl && !activeViewId,
    };
  }
  const { closedSliceDays, mainTree } = splitClosedSliceAndMainTree(filters, defs, {
    excludeFieldIds: excludeFromServerTree,
    fieldKeyMap,
  });
  const baseFullTree =
    filterStateToFilterTree(filters, defs, {
      excludeFieldIds: excludeFromServerTree,
      fieldKeyMap,
    }) ?? mainTree;
  // Срез `recent_14d` без доп. правил шлём деревом; со сложными правилами — через `recentClosedDays`.
  const wireTree = mainTree ?? (closedSliceDays ? baseFullTree : null);
  const saveTree = includeTogglesInSave
    ? (filterStateToFilterTree(filters, defs, {
        excludeFieldIds: excludeFromServerTree,
        fieldKeyMap,
        includeToggles: true,
      }) ?? wireTree)
    : wireTree;
  const withinUrl = isFilterTreeWithinUrlLimit(wireTree);
  return {
    filterTree: withinUrl ? wireTree : null,
    fullTree: saveTree,
    viewId: activeViewId ?? undefined,
    closedSliceDays: mainTree && closedSliceDays ? closedSliceDays : null,
    exceedsUrlLimit: !withinUrl && !activeViewId,
  };
}

/** Определяет список видимых полей быстрого поповера (сервер → дефолты модуля → 4–5 первых). */
export function computeVisibleFieldIds<T>(
  defs: readonly FilterFieldDef<T>[],
  effectiveVisibleFields: readonly string[] | null | undefined,
  defaultVisibleFields?: readonly string[],
): string[] {
  const allIds = defs.filter((d) => !d.hidden).map((d) => d.id);
  const allowed = new Set(allIds);
  if (effectiveVisibleFields && effectiveVisibleFields.length > 0) {
    const valid = effectiveVisibleFields.filter((id) => allowed.has(id));
    if (valid.length > 0) return valid;
  }
  if (defaultVisibleFields && defaultVisibleFields.length > 0) {
    const valid = defaultVisibleFields.filter((id) => allowed.has(id));
    if (valid.length > 0) return valid;
  }
  const marked = defs.filter((d) => !d.hidden && d.defaultVisible).map((d) => d.id);
  return marked.length > 0 ? marked : allIds.slice(0, 5);
}
