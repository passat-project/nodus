/* eslint-disable nodus-internal/max-lines-warn -- состояние рабочего пространства фильтров: effectivePin, эпохи дефолтов, откат колонок и URL-переопределение (#1319, #1970) */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BUILTIN_TASK_RECENT_14D_ID,
  effectiveFilterTree,
  systemBuiltinDefaultForViewKey,
  type FilterGroup,
  type FilterWorkspaceResponse,
  type SavedView,
} from '@nodus/contracts';

import { filterTreeToFilterState, isComplexFilterTree } from './filter-tree-codec.js';
import {
  computeInitialFilterState,
  resolveBuiltinFilterState,
  savedViewContentSig,
} from './filter-workspace-helpers.js';
import { isActiveFilter, type FilterState } from './list-filters.js';
import type { FilterColumnsBridge, FilterExtBridge } from './use-filter-workspace.js';
import type { FilterPreset } from './use-list-toolbar.js';

/** Начальное состояние фильтров, восстановленное из URL (переключение видов / F5, #1970). */
export interface InitialFilterWorkspaceState {
  /** Текстовый поисковый запрос из URL. */
  query?: string;
  /** Признак явного переопределения фильтров из URL (не даёт `effectivePin` затереть их при старте). */
  hasFilterOverride?: boolean;
  /** Быстрые фильтры из URL. */
  filters?: FilterState;
  /** Идентификатор встроенного пресета из URL. */
  activeBuiltinId?: string | null;
  /** Идентификатор сохранённого вида из URL. */
  activeViewId?: string | null;
  /** Сложное дерево условий из URL. */
  advancedTree?: FilterGroup | null;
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
  initialState,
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
  initialState?: InitialFilterWorkspaceState;
}) {
  const effectiveScopeKey = scopeKey ?? viewKey;
  const hasInitialOverride = Boolean(initialState?.hasFilterOverride);
  const [renderedScopeKey, setRenderedScopeKey] = useState(effectiveScopeKey);
  const [query, setQuery] = useState(() => initialState?.query ?? '');
  const [filters, setFiltersState] = useState<FilterState>(() =>
    hasInitialOverride
      ? { ...(initialState?.filters ?? {}) }
      : computeInitialFilterState(cachedInitial, viewKey, builtinPresets, reverseKeyMap),
  );
  const [advancedTree, setAdvancedTree] = useState<FilterGroup | null>(() =>
    hasInitialOverride ? (initialState?.advancedTree ?? null) : null,
  );
  const [activeViewId, setActiveViewId] = useState<string | null>(() =>
    hasInitialOverride
      ? (initialState?.activeViewId ?? null)
      : cachedInitial?.effectivePin?.kind === 'view'
        ? cachedInitial.effectivePin.viewId
        : null,
  );
  const [activeBuiltinId, setActiveBuiltinId] = useState<string | null>(() => {
    if (hasInitialOverride) return initialState?.activeBuiltinId ?? null;
    if (cachedInitial?.effectivePin?.kind === 'builtin')
      return cachedInitial.effectivePin.builtinId;
    return !cachedInitial ? systemBuiltinDefaultForViewKey(viewKey) : null;
  });
  const [isUserTouched, setIsUserTouched] = useState(hasInitialOverride);

  // Синхронный сброс состояния при смене `scopeKey` во время рендера (#1925):
  // исключает промежуточные запросы со старым `filterTree` от прошлого типа/поверхности
  // и пустой выборкой `{}` без `recent_14d` до ответа `GET /views/workspace`.
  if (renderedScopeKey !== effectiveScopeKey) {
    setRenderedScopeKey(effectiveScopeKey);
    setQuery('');
    setFiltersState(
      computeInitialFilterState(cachedInitial, viewKey, builtinPresets, reverseKeyMap),
    );
    setAdvancedTree(null);
    setActiveViewId(
      cachedInitial?.effectivePin?.kind === 'view' ? cachedInitial.effectivePin.viewId : null,
    );
    setActiveBuiltinId(
      cachedInitial?.effectivePin?.kind === 'builtin'
        ? cachedInitial.effectivePin.builtinId
        : !cachedInitial
          ? systemBuiltinDefaultForViewKey(viewKey)
          : null,
    );
    setIsUserTouched(false);
  }

  /** Снапшот исходных колонок и привязанная функция отката того скоупа, где он был снят. */
  const baseColumnsRef = useRef<{
    ids: string[];
    restore: (ids: readonly string[]) => void;
  } | null>(null);
  /** Эпоха корпоративных дефолтов, применённая для текущего контекста. */
  const lastDefaultsEpochRef = useRef<number | null>(null);
  /** `scopeKey`, для которого уже прошла первичная синхронизация с живым ответом сервера (`dataUpdatedAt > 0`). */
  const serverSyncedScopeRef = useRef<string | null>(null);
  /** Признак того, что пользователь вручную менял фильтры до прихода живого ответа сервера. */
  const userTouchedRef = useRef(hasInitialOverride);
  /** Предыдущий живой ответ сервера для детекта удаления вида только при обновлении `workspace`. */
  const lastLiveWorkspaceRef = useRef<FilterWorkspaceResponse | null>(null);
  const prevScopeKeyRef = useRef(effectiveScopeKey);
  const appliedViewSigRef = useRef<{ id: string; sig: string } | null>(null);

  /** Восстанавливает исходный набор колонок таблицы через захваченный мост того же скоупа. */
  const restoreBaseColumnsIfNeeded = useCallback(() => {
    const saved = baseColumnsRef.current;
    if (saved) {
      baseColumnsRef.current = null;
      saved.restore(saved.ids);
    }
  }, []);

  const restoreBaseColumnsRef = useRef(restoreBaseColumnsIfNeeded);
  restoreBaseColumnsRef.current = restoreBaseColumnsIfNeeded;
  useEffect(() => () => restoreBaseColumnsRef.current(), []);

  /** Общая синхронизация дерева условий в локальный `advancedTree` / `filters`. */
  const applyTreeToLocalState = useCallback(
    (tree: FilterGroup | null) => {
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

  /** Внутреннее применение сохранённого вида без пометки `userTouchedRef`. */
  const applySavedViewInternal = useCallback(
    (view: SavedView) => {
      appliedViewSigRef.current = { id: view.id, sig: savedViewContentSig(view) };
      setActiveViewId(view.id);
      setActiveBuiltinId(null);
      applyTreeToLocalState(effectiveFilterTree(view));
      if (extBridge) extBridge.applyViewExt(view);
      if (view.includeColumns && columnsBridge && view.columns.length > 0) {
        if (!baseColumnsRef.current) {
          baseColumnsRef.current = {
            ids: columnsBridge.snapshotLocalColumns?.() ?? columnsBridge.snapshotColumns(),
            restore: columnsBridge.restoreLocalColumns ?? columnsBridge.applyColumns,
          };
        }
        columnsBridge.applyColumns(view.columns.map((c) => c.field));
      } else {
        restoreBaseColumnsIfNeeded();
      }
    },
    [applyTreeToLocalState, columnsBridge, extBridge, restoreBaseColumnsIfNeeded],
  );

  /** Внутреннее применение встроенного пресета без пометки `userTouchedRef`. */
  const applyBuiltinInternal = useCallback(
    (builtinId: string) => {
      restoreBaseColumnsIfNeeded();
      appliedViewSigRef.current = null;
      setActiveViewId(null);
      setActiveBuiltinId(builtinId);
      setAdvancedTree(null);
      setFiltersState(resolveBuiltinFilterState(builtinId, builtinPresets, reverseKeyMap));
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

  const applySavedView = useCallback(
    (v: SavedView) => {
      userTouchedRef.current = true;
      setIsUserTouched(true);
      applySavedViewInternal(v);
    },
    [applySavedViewInternal],
  );
  const applyBuiltin = useCallback(
    (id: string) => {
      userTouchedRef.current = true;
      setIsUserTouched(true);
      applyBuiltinInternal(id);
    },
    [applyBuiltinInternal],
  );
  const resetAll = useCallback(() => {
    userTouchedRef.current = true;
    setIsUserTouched(true);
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
      appliedViewSigRef.current = null;
      // Побочный откат временно подменённых колонок и sort/group/totals старого скоупа (#1925);
      // сами `filters`/`activeViewId`/`activeBuiltinId` уже синхронно пересчитаны в рендере.
      restoreBaseColumnsIfNeeded();
      if (extBridge) extBridge.resetExt();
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
      if (!userTouchedRef.current || isNewAdminEpoch) {
        syncPin(true);
        return;
      }
    }

    if (!activeViewId) return;
    const activeView = workspace.views.find((v) => v.id === activeViewId);
    if (!activeView) {
      if (workspaceChanged && appliedViewSigRef.current?.id === activeViewId)
        resetAllInternal(true);
      else if (!appliedViewSigRef.current)
        // Вид перенесён из URL другого представления (напр. Список → Канбан): снимаем ссылку, но оставляем условия (#1970).
        setActiveViewId(null);
      return;
    }
    const nextSig = savedViewContentSig(activeView);
    if (!appliedViewSigRef.current) {
      // Первое обнаружение вида после восстановления `activeViewId` из URL:
      // применяем его колонки/ext-настройки и фиксируем подпись (#1970).
      applySavedViewInternal(activeView);
    } else if (
      appliedViewSigRef.current.id === activeView.id &&
      appliedViewSigRef.current.sig !== nextSig
    ) {
      applySavedViewInternal(activeView);
    } else if (appliedViewSigRef.current.id !== activeView.id) {
      appliedViewSigRef.current = { id: activeView.id, sig: nextSig };
    }
  }, [
    activeBuiltinId,
    activeViewId,
    applyBuiltinInternal,
    applySavedViewInternal,
    dataUpdatedAt,
    effectiveScopeKey,
    extBridge,
    isPlaceholderData,
    resetAllInternal,
    restoreBaseColumnsIfNeeded,
    workspace,
  ]);

  /** Обновляет одно поле быстрого фильтра, сбрасывает привязку к активному виду и возвращает базовые колонки. */
  const setFilter = useCallback(
    (id: string, value: FilterState[string]) => {
      userTouchedRef.current = true;
      setIsUserTouched(true);
      restoreBaseColumnsIfNeeded();
      appliedViewSigRef.current = null;
      setActiveViewId(null);
      setActiveBuiltinId((prev) =>
        prev === BUILTIN_TASK_RECENT_14D_ID && isActiveFilter(value) ? prev : null,
      );
      setAdvancedTree(null);
      setFiltersState((prev) => {
        const next = { ...prev };
        if (!isActiveFilter(value)) delete next[id];
        else next[id] = value;
        return next;
      });
    },
    [restoreBaseColumnsIfNeeded],
  );

  /** Полностью заменяет состояние быстрых фильтров (сброс активного вида и сложного дерева). */
  const setFilters = useCallback(
    (state: FilterState) => {
      userTouchedRef.current = true;
      setIsUserTouched(true);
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
      setIsUserTouched(true);
      restoreBaseColumnsIfNeeded();
      appliedViewSigRef.current = null;
      setActiveViewId(null);
      setActiveBuiltinId(null);
      applyTreeToLocalState(tree);
    },
    [applyTreeToLocalState, restoreBaseColumnsIfNeeded],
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
    isUserTouched,
    restoreBaseColumnsIfNeeded,
    applySavedView,
    applyBuiltin,
    setFilter,
    setFilters,
    resetAll,
    applyAdvancedTree,
  };
}
