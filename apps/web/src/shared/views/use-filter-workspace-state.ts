import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BUILTIN_TASK_RECENT_14D_ID,
  builtinFilterTreeById,
  effectiveFilterTree,
  systemBuiltinDefaultForViewKey,
  type FilterGroup,
  type FilterWorkspaceResponse,
  type SavedView,
} from '@nodus/contracts';

import {
  CLOSED_SLICE_FIELD_ID,
  filterTreeToFilterState,
  isComplexFilterTree,
} from './filter-tree-codec.js';
import { computeInitialFilterState } from './filter-workspace-helpers.js';
import { isActiveFilter, type FilterState } from './list-filters.js';
import type { FilterColumnsBridge, FilterExtBridge } from './use-filter-workspace.js';
import type { FilterPreset } from './use-list-toolbar.js';

/**
 * Внутренний хук локального состояния фильтров рабочего пространства (#1319):
 * хранит активные фильтры/вид/дерево, синхронизируется с `effectivePin` по эпохам
 * и управляет откатом колонок при переключении видов.
 */
export function useFilterWorkspaceState({
  viewKey,
  workspace,
  cachedInitial,
  builtinPresets,
  reverseKeyMap,
  columnsBridge,
  extBridge,
}: {
  viewKey: string;
  workspace: FilterWorkspaceResponse | undefined;
  cachedInitial: FilterWorkspaceResponse | undefined;
  builtinPresets: readonly FilterPreset[];
  reverseKeyMap?: Readonly<Record<string, string>>;
  columnsBridge?: FilterColumnsBridge;
  extBridge?: FilterExtBridge;
}) {
  const [query, setQuery] = useState('');
  const [filters, setFiltersState] = useState<FilterState>(() =>
    computeInitialFilterState(cachedInitial, viewKey, builtinPresets, reverseKeyMap),
  );
  const [advancedTree, setAdvancedTree] = useState<FilterGroup | null>(null);
  const [activeViewId, setActiveViewId] = useState<string | null>(() =>
    cachedInitial?.effectivePin?.kind === 'view' ? cachedInitial.effectivePin.viewId : null,
  );
  const [activeBuiltinId, setActiveBuiltinId] = useState<string | null>(() => {
    if (cachedInitial?.effectivePin?.kind === 'builtin')
      return cachedInitial.effectivePin.builtinId;
    return !cachedInitial ? systemBuiltinDefaultForViewKey(viewKey) : null;
  });

  const baseColumnsRef = useRef<string[] | null>(null);
  const appliedEpochRef = useRef<string>('');
  const prevViewKeyRef = useRef(viewKey);

  /** Восстанавливает исходный набор колонок таблицы, если он был временно подменён сохранённым видом. */
  const restoreBaseColumnsIfNeeded = useCallback(() => {
    if (baseColumnsRef.current && columnsBridge) {
      columnsBridge.applyColumns(baseColumnsRef.current);
      baseColumnsRef.current = null;
    }
  }, [columnsBridge]);

  /** Применяет сохранённое представление: фильтры, дерево условий, ext-настройки и колонки. */
  const applySavedView = useCallback(
    (view: SavedView) => {
      const tree = effectiveFilterTree(view);
      setActiveViewId(view.id);
      setActiveBuiltinId(null);
      if (isComplexFilterTree(tree)) {
        setAdvancedTree(tree);
        setFiltersState({});
      } else {
        setAdvancedTree(null);
        setFiltersState(filterTreeToFilterState(tree, reverseKeyMap));
      }
      if (extBridge) extBridge.applyViewExt(view);
      if (view.includeColumns && columnsBridge && view.columns.length > 0) {
        if (!baseColumnsRef.current) baseColumnsRef.current = columnsBridge.snapshotColumns();
        columnsBridge.applyColumns(view.columns.map((c) => c.field));
      } else {
        restoreBaseColumnsIfNeeded();
      }
    },
    [columnsBridge, extBridge, restoreBaseColumnsIfNeeded, reverseKeyMap],
  );

  /** Применяет встроенный пресет (включая срез «Завершённые 14 дн.») и откатывает колонки. */
  const applyBuiltin = useCallback(
    (builtinId: string) => {
      restoreBaseColumnsIfNeeded();
      setActiveViewId(null);
      setActiveBuiltinId(builtinId);
      setAdvancedTree(null);
      if (builtinId === BUILTIN_TASK_RECENT_14D_ID) {
        setFiltersState({ [CLOSED_SLICE_FIELD_ID]: '14' });
        return;
      }
      const preset = builtinPresets.find((p) => p.id === builtinId);
      if (preset) setFiltersState({ ...preset.state });
      else {
        const tree = builtinFilterTreeById(builtinId);
        setFiltersState(tree ? filterTreeToFilterState(tree, reverseKeyMap) : {});
      }
    },
    [builtinPresets, restoreBaseColumnsIfNeeded, reverseKeyMap],
  );

  useEffect(() => {
    const viewKeyChanged = prevViewKeyRef.current !== viewKey;
    if (viewKeyChanged) {
      prevViewKeyRef.current = viewKey;
      appliedEpochRef.current = '';
      setQuery('');
      baseColumnsRef.current = null;
    }
    if (!workspace) return;
    const epochSig = `${viewKey}:${workspace.companyDefaultsMeta.defaultsEpoch}:${JSON.stringify(workspace.effectivePin)}`;
    if (appliedEpochRef.current === epochSig && !viewKeyChanged) return;
    const isInitialOrNewEpoch =
      appliedEpochRef.current === '' ||
      appliedEpochRef.current.split(':')[1] !== String(workspace.companyDefaultsMeta.defaultsEpoch);
    appliedEpochRef.current = epochSig;
    if (!isInitialOrNewEpoch) return;

    const pin = workspace.effectivePin;
    if (pin?.kind === 'view') {
      const found = workspace.views.find((v) => v.id === pin.viewId);
      if (found) applySavedView(found);
    } else if (pin?.kind === 'builtin') {
      applyBuiltin(pin.builtinId);
    } else if (viewKeyChanged) {
      setActiveViewId(null);
      setActiveBuiltinId(null);
      setAdvancedTree(null);
      setFiltersState({});
    }
  }, [applyBuiltin, applySavedView, viewKey, workspace]);

  /** Обновляет одно поле быстрого фильтра и сбрасывает привязку к активному виду. */
  const setFilter = useCallback((id: string, value: FilterState[string]) => {
    setActiveViewId(null);
    if (id === CLOSED_SLICE_FIELD_ID && !isActiveFilter(value)) setActiveBuiltinId(null);
    setAdvancedTree(null);
    setFiltersState((prev) => {
      const next = { ...prev };
      if (!isActiveFilter(value)) delete next[id];
      else next[id] = value;
      return next;
    });
  }, []);

  /** Полностью заменяет состояние быстрых фильтров (сброс активного вида и сложного дерева). */
  const setFilters = useCallback(
    (state: FilterState) => {
      restoreBaseColumnsIfNeeded();
      setActiveViewId(null);
      setActiveBuiltinId(null);
      setAdvancedTree(null);
      setFiltersState({ ...state });
    },
    [restoreBaseColumnsIfNeeded],
  );

  /** Сбрасывает все фильтры, активный вид, сложное дерево и ext-настройки. */
  const resetAll = useCallback(() => {
    restoreBaseColumnsIfNeeded();
    setActiveViewId(null);
    setActiveBuiltinId(null);
    setAdvancedTree(null);
    setFiltersState({});
    if (extBridge) extBridge.resetExt();
  }, [extBridge, restoreBaseColumnsIfNeeded]);

  /** Применяет дерево условий из окна «Расширенный фильтр» (либо упрощает его в панель). */
  const applyAdvancedTree = useCallback(
    (tree: FilterGroup | null) => {
      setActiveViewId(null);
      setActiveBuiltinId(null);
      if (!tree || tree.items.length === 0) {
        setAdvancedTree(null);
        setFiltersState({});
        return;
      }
      if (isComplexFilterTree(tree)) {
        setAdvancedTree(tree);
        setFiltersState({});
      } else {
        setAdvancedTree(null);
        setFiltersState(filterTreeToFilterState(tree, reverseKeyMap));
      }
    },
    [reverseKeyMap],
  );

  return {
    query,
    setQuery,
    filters,
    advancedTree,
    activeViewId,
    setActiveViewId,
    activeBuiltinId,
    setActiveBuiltinId,
    restoreBaseColumnsIfNeeded,
    applySavedView,
    applyBuiltin,
    setFilter,
    setFilters,
    resetAll,
    applyAdvancedTree,
  };
}
