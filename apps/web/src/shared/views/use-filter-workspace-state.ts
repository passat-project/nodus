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

/** Сигнатура содержимого сохранённого вида для переприменения при обновлении с сервера без F5. */
function savedViewContentSig(view: SavedView): string {
  return `${JSON.stringify(view.filterTree ?? null)}|${view.includeColumns}|${JSON.stringify(view.columns)}`;
}

/**
 * Внутренний хук локального состояния фильтров рабочего пространства (#1319):
 * хранит активные фильтры/вид/дерево, синхронизируется с `effectivePin` по эпохам
 * и управляет откатом колонок при переключении видов.
 */
export function useFilterWorkspaceState({
  viewKey,
  scopeKey,
  workspace,
  isPlaceholderData,
  cachedInitial,
  builtinPresets,
  reverseKeyMap,
  columnsBridge,
  extBridge,
}: {
  viewKey: string;
  scopeKey?: string;
  workspace: FilterWorkspaceResponse | undefined;
  isPlaceholderData?: boolean;
  cachedInitial: FilterWorkspaceResponse | undefined;
  builtinPresets: readonly FilterPreset[];
  reverseKeyMap?: Readonly<Record<string, string>>;
  columnsBridge?: FilterColumnsBridge;
  extBridge?: FilterExtBridge;
}) {
  const effectiveScopeKey = scopeKey ?? viewKey;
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
  const lastDefaultsEpochRef = useRef<number | null>(null);
  const prevScopeKeyRef = useRef(effectiveScopeKey);
  const appliedViewSigRef = useRef<{ id: string; sig: string } | null>(null);

  /** Восстанавливает исходный набор колонок таблицы, если он был временно подменён сохранённым видом. */
  const restoreBaseColumnsIfNeeded = useCallback(() => {
    if (baseColumnsRef.current && columnsBridge) {
      const restore = columnsBridge.restoreLocalColumns ?? columnsBridge.applyColumns;
      restore(baseColumnsRef.current);
      baseColumnsRef.current = null;
    }
  }, [columnsBridge]);

  /** Применяет сохранённое представление: фильтры, дерево условий, ext-настройки и колонки. */
  const applySavedView = useCallback(
    (view: SavedView) => {
      appliedViewSigRef.current = { id: view.id, sig: savedViewContentSig(view) };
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
        if (!baseColumnsRef.current) {
          baseColumnsRef.current =
            columnsBridge.snapshotLocalColumns?.() ?? columnsBridge.snapshotColumns();
        }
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
      appliedViewSigRef.current = null;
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

  /** Сбрасывает все фильтры, активный вид, сложное дерево и ext-настройки. */
  const resetAll = useCallback(() => {
    restoreBaseColumnsIfNeeded();
    appliedViewSigRef.current = null;
    setActiveViewId(null);
    setActiveBuiltinId(null);
    setAdvancedTree(null);
    setFiltersState({});
    if (extBridge) extBridge.resetExt();
  }, [extBridge, restoreBaseColumnsIfNeeded]);

  useEffect(() => {
    const scopeChanged = prevScopeKeyRef.current !== effectiveScopeKey;
    if (scopeChanged) {
      prevScopeKeyRef.current = effectiveScopeKey;
      lastDefaultsEpochRef.current = null;
      appliedViewSigRef.current = null;
      setQuery('');
      baseColumnsRef.current = null;
      setActiveViewId(null);
      setActiveBuiltinId(null);
      setAdvancedTree(null);
      setFiltersState({});
    }
    if (!workspace || isPlaceholderData) return;

    const currentEpoch = workspace.companyDefaultsMeta.defaultsEpoch;
    const isInitialOrNewEpoch =
      lastDefaultsEpochRef.current === null || lastDefaultsEpochRef.current !== currentEpoch;
    if (isInitialOrNewEpoch) {
      const hadEpochBefore = lastDefaultsEpochRef.current !== null;
      lastDefaultsEpochRef.current = currentEpoch;
      const pin = workspace.effectivePin;
      if (pin?.kind === 'view') {
        const found = workspace.views.find((v) => v.id === pin.viewId);
        if (found) applySavedView(found);
        else if (hadEpochBefore || scopeChanged) resetAll();
      } else if (pin?.kind === 'builtin') {
        applyBuiltin(pin.builtinId);
      } else if (
        hadEpochBefore ||
        scopeChanged ||
        cachedInitial?.effectivePin != null ||
        (currentEpoch > 1 && (activeBuiltinId !== null || activeViewId !== null))
      ) {
        resetAll();
      }
      return;
    }

    if (!activeViewId) return;
    const activeView = workspace.views.find((v) => v.id === activeViewId);
    if (!activeView) return;
    const nextSig = savedViewContentSig(activeView);
    if (
      appliedViewSigRef.current &&
      appliedViewSigRef.current.id === activeView.id &&
      appliedViewSigRef.current.sig !== nextSig
    ) {
      applySavedView(activeView);
    } else if (!appliedViewSigRef.current) {
      appliedViewSigRef.current = { id: activeView.id, sig: nextSig };
    }
  }, [
    activeBuiltinId,
    activeViewId,
    applyBuiltin,
    applySavedView,
    cachedInitial?.effectivePin,
    effectiveScopeKey,
    isPlaceholderData,
    resetAll,
    workspace,
  ]);

  /** Обновляет одно поле быстрого фильтра и сбрасывает привязку к активному виду. */
  const setFilter = useCallback((id: string, value: FilterState[string]) => {
    appliedViewSigRef.current = null;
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
      appliedViewSigRef.current = null;
      setActiveViewId(null);
      setActiveBuiltinId(null);
      setAdvancedTree(null);
      setFiltersState({ ...state });
    },
    [restoreBaseColumnsIfNeeded],
  );

  /** Применяет дерево условий из окна «Расширенный фильтр» (либо упрощает его в панель). */
  const applyAdvancedTree = useCallback(
    (tree: FilterGroup | null) => {
      appliedViewSigRef.current = null;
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
