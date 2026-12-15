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
  dataUpdatedAt,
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
  dataUpdatedAt?: number;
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
  /** Эпоха корпоративных дефолтов, применённая для текущего контекста. */
  const lastDefaultsEpochRef = useRef<number | null>(null);
  /** `scopeKey`, для которого уже прошла первичная синхронизация с живым ответом сервера (`dataUpdatedAt > 0`). */
  const serverSyncedScopeRef = useRef<string | null>(null);
  /** Признак того, что пользователь вручную менял фильтры до прихода живого ответа сервера. */
  const userTouchedRef = useRef(false);
  /** Предыдущий живой ответ сервера для детекта удаления вида только при обновлении `workspace`. */
  const lastLiveWorkspaceRef = useRef<FilterWorkspaceResponse | null>(null);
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

  /** Внутреннее применение сохранённого вида без пометки `userTouchedRef`. */
  const applySavedViewInternal = useCallback(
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

  /** Внутреннее применение встроенного пресета без пометки `userTouchedRef`. */
  const applyBuiltinInternal = useCallback(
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

  /** Внутренний сброс фильтров без пометки `userTouchedRef`. */
  const resetAllInternal = useCallback(
    (resetExt = true) => {
      restoreBaseColumnsIfNeeded();
      appliedViewSigRef.current = null;
      setActiveViewId(null);
      setActiveBuiltinId(null);
      setAdvancedTree(null);
      setFiltersState({});
      if (resetExt && extBridge) extBridge.resetExt();
    },
    [extBridge, restoreBaseColumnsIfNeeded],
  );

  /** Применяет сохранённое представление по действию пользователя и фиксирует `userTouchedRef`. */
  const applySavedView = useCallback(
    (v: SavedView) => {
      userTouchedRef.current = true;
      applySavedViewInternal(v);
    },
    [applySavedViewInternal],
  );
  /** Применяет встроенный пресет по действию пользователя и фиксирует `userTouchedRef`. */
  const applyBuiltin = useCallback(
    (id: string) => {
      userTouchedRef.current = true;
      applyBuiltinInternal(id);
    },
    [applyBuiltinInternal],
  );
  /** Сбрасывает фильтры, активный вид и ext-настройки по действию пользователя. */
  const resetAll = useCallback(() => {
    userTouchedRef.current = true;
    resetAllInternal();
  }, [resetAllInternal]);

  useEffect(() => {
    const scopeChanged = prevScopeKeyRef.current !== effectiveScopeKey;
    if (scopeChanged) {
      prevScopeKeyRef.current = effectiveScopeKey;
      lastDefaultsEpochRef.current = null;
      serverSyncedScopeRef.current = null;
      lastLiveWorkspaceRef.current = null;
      userTouchedRef.current = false;
      setQuery('');
      baseColumnsRef.current = null;
      resetAllInternal(false);
    }
    if (!workspace || isPlaceholderData) return;

    const currentEpoch = workspace.companyDefaultsMeta.defaultsEpoch;
    const isLiveResponse = dataUpdatedAt === undefined || dataUpdatedAt > 0;
    const isNewAdminEpoch =
      isLiveResponse &&
      lastDefaultsEpochRef.current !== null &&
      currentEpoch > lastDefaultsEpochRef.current;

    /** Синхронизирует состояние с закреплённым `effectivePin` (с правом сброса для живого ответа). */
    const syncPin = (allowReset: boolean) => {
      const pin = workspace.effectivePin;
      if (pin?.kind === 'view') {
        const found = workspace.views.find((v) => v.id === pin.viewId);
        if (found) {
          if (
            appliedViewSigRef.current?.id !== found.id ||
            appliedViewSigRef.current.sig !== savedViewContentSig(found)
          ) {
            applySavedViewInternal(found);
          }
        } else if (allowReset) {
          resetAllInternal(true);
        }
      } else if (pin?.kind === 'builtin') {
        applyBuiltinInternal(pin.builtinId);
      } else if (allowReset) {
        if (activeViewId !== null || isNewAdminEpoch) resetAllInternal(true);
        else if (activeBuiltinId !== null) resetAllInternal(false);
      }
    };

    if (!isLiveResponse) {
      if (lastDefaultsEpochRef.current === null) {
        lastDefaultsEpochRef.current = currentEpoch;
        if (!userTouchedRef.current) syncPin(false);
      }
      return;
    }

    const workspaceChanged = lastLiveWorkspaceRef.current !== workspace;
    lastLiveWorkspaceRef.current = workspace;
    if (serverSyncedScopeRef.current !== effectiveScopeKey || isNewAdminEpoch) {
      serverSyncedScopeRef.current = effectiveScopeKey;
      lastDefaultsEpochRef.current = currentEpoch;
      if (!userTouchedRef.current || isNewAdminEpoch) syncPin(true);
      return;
    }

    if (!activeViewId) return;
    const activeView = workspace.views.find((v) => v.id === activeViewId);
    if (!activeView) {
      if (workspaceChanged && appliedViewSigRef.current?.id === activeViewId)
        resetAllInternal(true);
      return;
    }
    const nextSig = savedViewContentSig(activeView);
    if (
      appliedViewSigRef.current &&
      appliedViewSigRef.current.id === activeView.id &&
      appliedViewSigRef.current.sig !== nextSig
    ) {
      applySavedViewInternal(activeView);
    } else if (!appliedViewSigRef.current || appliedViewSigRef.current.id !== activeView.id) {
      appliedViewSigRef.current = { id: activeView.id, sig: nextSig };
    }
  }, [
    activeBuiltinId,
    activeViewId,
    applyBuiltinInternal,
    applySavedViewInternal,
    dataUpdatedAt,
    effectiveScopeKey,
    isPlaceholderData,
    resetAllInternal,
    workspace,
  ]);

  /** Обновляет одно поле быстрого фильтра и сбрасывает привязку к активному виду. */
  const setFilter = useCallback((id: string, value: FilterState[string]) => {
    userTouchedRef.current = true;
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
      userTouchedRef.current = true;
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
      userTouchedRef.current = true;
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
