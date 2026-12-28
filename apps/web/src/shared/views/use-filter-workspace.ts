import { useEffect, useMemo } from 'react';
import {
  filterTreeTargetsOtherActors,
  type FilterGroup,
  type ListEntity,
  type ListGroup,
  type ListSort,
  type ListTotal,
  type ListViewColumn,
  type SavedView,
  type SavedViewTaskScope,
} from '@nodus/contracts';

import { getCurrentUserId } from '../lib/current-user-id.js';
import { isComplexFilterTree } from './filter-tree-codec.js';
import {
  computeServerFilterState,
  computeVisibleFieldIds,
  readCachedWorkspace,
  writeCachedWorkspace,
} from './filter-workspace-helpers.js';
import type { FilterFieldDef } from './list-filters.js';
import { buildWorkspaceScopeKey } from './list-filters-storage.js';
import { useFilterWorkspaceQuery } from './list-ext/saved-views-api.js';
import { useActorTokenLabels } from './use-actor-token-labels.js';
import { useFilterWorkspaceMutations } from './use-filter-workspace-mutations.js';
import {
  useFilterWorkspaceState,
  type InitialFilterWorkspaceState,
} from './use-filter-workspace-state.js';
import type { FilterPreset } from './use-list-toolbar.js';

export type { InitialFilterWorkspaceState } from './use-filter-workspace-state.js';

/** Колбэки синхронизации колонок таблицы с фильтрами, у которых `includeColumns === true` (C8). */
export interface FilterColumnsBridge {
  snapshotColumns: () => string[];
  applyColumns: (fieldIds: readonly string[]) => void;
  /** Снимок всех видимых локальных колонок (`f.id`, включая клиентские) для безопасного отката. */
  snapshotLocalColumns?: () => string[];
  /** Восстанавливает видимые колонки по их локальным идентификаторам `f.id`. */
  restoreLocalColumns?: (fieldIds: readonly string[]) => void;
}

/** Колбэки синхронизации Группировки / Итогов / Сортировки при применении фильтра. */
export interface FilterExtBridge {
  applyViewExt: (view: SavedView) => void;
  resetExt: () => void;
  getExtSnapshot: () => {
    sort: ListSort[];
    group?: ListGroup;
    totals: ListTotal[];
    columns: ListViewColumn[];
  };
}

/**
 * Единый хук рабочего пространства фильтров (#1319):
 * заменяет `localStorage`-пресеты v1 на серверный `GET /views/workspace`,
 * управляет видимыми полями поповера (`+ Добавить поле`), скрепкой, общими фильтрами,
 * командой «Применить для всех» и откатом колонок (`baseColumnsRef`).
 */
export function useFilterWorkspace<T>({
  viewKey,
  entity,
  defs,
  builtinPresets = [],
  defaultVisibleFields,
  projectId,
  registryId,
  excludeFromServerTree,
  fieldKeyMap,
  reverseKeyMap,
  columnsBridge,
  extBridge,
  advancedEnabled = true,
  manualTaskScope,
  defaultTaskScope,
  onApplyTaskScope,
  initialState,
}: {
  viewKey: string;
  entity: ListEntity;
  defs: readonly FilterFieldDef<T>[];
  builtinPresets?: readonly FilterPreset[];
  defaultVisibleFields?: readonly string[];
  projectId?: string;
  registryId?: string;
  excludeFromServerTree?: ReadonlySet<string>;
  fieldKeyMap?: Readonly<Record<string, string>>;
  reverseKeyMap?: Readonly<Record<string, string>>;
  columnsBridge?: FilterColumnsBridge;
  extBridge?: FilterExtBridge;
  advancedEnabled?: boolean;
  /** Ручное переопределение охвата из шапки журнала (`TaskModeSwitch`, выше `activeViewTaskScope`, #1962). */
  manualTaskScope?: SavedViewTaskScope;
  /** Базовый охват журнала задач (`'mine' | 'all'`), подхватываемый при сохранении фильтра (#1962). */
  defaultTaskScope?: SavedViewTaskScope;
  /** Применение охвата задач из окна «Расширенный фильтр» с привязкой к целевому состоянию (#1962). */
  onApplyTaskScope?: (
    scope: SavedViewTaskScope,
    target?: {
      activeViewId: string | null;
      taskScope?: SavedViewTaskScope;
      tree: FilterGroup | null;
    },
  ) => void;
  /** Начальное состояние поиска и фильтров из URL (#1970). */
  initialState?: InitialFilterWorkspaceState;
}) {
  const userId = getCurrentUserId();
  const scopeKey = useMemo(
    () => buildWorkspaceScopeKey(viewKey, projectId, registryId),
    [projectId, registryId, viewKey],
  );
  const cachedInitial = useMemo(() => readCachedWorkspace(userId, scopeKey), [scopeKey, userId]);

  const workspaceQuery = useFilterWorkspaceQuery({
    viewKey,
    entity,
    projectId,
    registryId,
    initialData: cachedInitial,
  });

  const workspace = workspaceQuery.data;
  const views = useMemo(() => workspace?.views ?? [], [workspace?.views]);
  const effectivePin = workspace?.effectivePin ?? null;
  const canManageCompanyDefaults = workspace?.canManageCompanyDefaults ?? false;

  useEffect(() => {
    // Не кэшируем placeholder-данные от предыдущего scopeKey, пока грузится новый.
    if (workspace && !workspaceQuery.isPlaceholderData) {
      writeCachedWorkspace(userId, scopeKey, workspace);
    }
  }, [scopeKey, userId, workspace, workspaceQuery.isPlaceholderData]);

  const state = useFilterWorkspaceState({
    viewKey,
    scopeKey,
    workspace,
    isPlaceholderData: workspaceQuery.isPlaceholderData,
    dataUpdatedAt: workspaceQuery.dataUpdatedAt,
    cachedInitial,
    builtinPresets,
    reverseKeyMap,
    columnsBridge,
    extBridge,
    initialState,
  });

  // Догруженные справочные подписи для `ActorToken` в активных фильтрах без кэша `labels`.
  const actorLabels = useActorTokenLabels(state.filters);

  const serverFilter = useMemo(
    () =>
      computeServerFilterState({
        advancedTree: state.advancedTree,
        activeViewId: state.activeViewId,
        filters: state.filters,
        defs,
        excludeFromServerTree,
        fieldKeyMap,
        includeTogglesInSave: entity === 'meeting',
      }),
    [
      state.activeViewId,
      state.advancedTree,
      defs,
      entity,
      excludeFromServerTree,
      fieldKeyMap,
      state.filters,
    ],
  );

  const visibleFieldIds = useMemo(
    () => computeVisibleFieldIds(defs, workspace?.effectiveVisibleFields, defaultVisibleFields),
    [defaultVisibleFields, defs, workspace?.effectiveVisibleFields],
  );

  const activeViewTaskScope = useMemo(
    () =>
      state.activeViewId ? views.find((v) => v.id === state.activeViewId)?.taskScope : undefined,
    [state.activeViewId, views],
  );

  // Эффективный охват журнала задач (порядок приоритетов 1:1 с `resolveJournalEffectiveMode`, #1962).
  const effectiveDefaultTaskScope: SavedViewTaskScope | undefined = useMemo(() => {
    if (entity !== 'task' || projectId || !onApplyTaskScope) return undefined;
    if (state.filters.scope === 'all') return 'all';
    if (manualTaskScope === 'all' || manualTaskScope === 'mine') return manualTaskScope;
    if (
      typeof state.filters.role === 'string' &&
      state.filters.role &&
      state.filters.role !== 'decider'
    ) {
      return 'mine';
    }
    if (activeViewTaskScope === 'all' || activeViewTaskScope === 'mine') return activeViewTaskScope;
    if (filterTreeTargetsOtherActors(serverFilter.fullTree, userId)) return 'all';
    return defaultTaskScope === 'mine' || defaultTaskScope === 'all' ? defaultTaskScope : undefined;
  }, [
    activeViewTaskScope,
    defaultTaskScope,
    entity,
    manualTaskScope,
    onApplyTaskScope,
    projectId,
    serverFilter.fullTree,
    state.filters.role,
    state.filters.scope,
    userId,
  ]);

  const mutations = useFilterWorkspaceMutations({
    viewKey,
    entity,
    projectId,
    registryId,
    views,
    effectivePin,
    activeViewId: state.activeViewId,
    activeBuiltinId: state.activeBuiltinId,
    visibleFieldIds,
    fullTree: serverFilter.fullTree,
    defaultTaskScope: effectiveDefaultTaskScope,
    columnsBridge,
    extBridge,
    setFilter: state.setFilter,
    setActiveViewId: state.setActiveViewId,
    setActiveBuiltinId: state.setActiveBuiltinId,
    restoreBaseColumnsIfNeeded: state.restoreBaseColumnsIfNeeded,
  });

  const pinnedId =
    effectivePin?.kind === 'view'
      ? effectivePin.viewId
      : effectivePin?.kind === 'builtin'
        ? effectivePin.builtinId
        : undefined;

  return {
    query: state.query,
    setQuery: state.setQuery,
    filters: state.filters,
    setFilter: state.setFilter,
    setFilters: state.setFilters,
    resetAll: state.resetAll,
    presets: [] as FilterPreset[],
    pinnedId,
    savePreset: (name: string) => {
      void mutations.saveFilter({ name });
    },
    deletePreset: (id: string) => {
      void mutations.deleteFilter(id);
    },
    togglePin: (id: string) => {
      mutations.togglePinRef(
        views.some((v) => v.id === id)
          ? { kind: 'view', viewId: id }
          : { kind: 'builtin', builtinId: id },
      );
    },
    viewKey,
    scopeKey,
    entity,
    projectId,
    registryId,
    excludeFromServerTree,
    views,
    effectivePin,
    activeViewId: state.activeViewId,
    activeBuiltinId: state.activeBuiltinId,
    advancedTree: state.advancedTree,
    isUserTouched: state.isUserTouched,
    hasComplexTree: isComplexFilterTree(state.advancedTree),
    serverFilter,
    visibleFieldIds,
    addVisibleField: mutations.addVisibleField,
    hideVisibleField: mutations.hideVisibleField,
    setVisibleFields: mutations.setVisibleFields,
    applySavedView: state.applySavedView,
    applyBuiltin: state.applyBuiltin,
    applyAdvancedTree: state.applyAdvancedTree,
    togglePinRef: mutations.togglePinRef,
    saveFilter: mutations.saveFilter,
    updateFilter: mutations.updateFilter,
    deleteFilter: mutations.deleteFilter,
    applyDefaultsForAll: mutations.applyDefaultsForAll,
    canManageCompanyDefaults,
    canCreateCompanyFilter: canManageCompanyDefaults && !projectId && !registryId,
    getExtSnapshot: extBridge?.getExtSnapshot,
    snapshotColumns: columnsBridge?.snapshotColumns,
    advancedEnabled,
    activeViewTaskScope,
    defaultTaskScope: effectiveDefaultTaskScope,
    onApplyTaskScope,
    actorLabels,
    isPlaceholderData: workspaceQuery.isPlaceholderData,
    isLoadingWorkspace: workspaceQuery.isPending && !workspace,
  };
}

type FilterWorkspaceResult = ReturnType<typeof useFilterWorkspace>;
type FilterWorkspaceOptionalKeys =
  | 'scopeKey'
  | 'projectId'
  | 'registryId'
  | 'excludeFromServerTree'
  | 'canCreateCompanyFilter'
  | 'getExtSnapshot'
  | 'snapshotColumns'
  | 'activeViewTaskScope'
  | 'defaultTaskScope'
  | 'onApplyTaskScope'
  | 'actorLabels'
  | 'isPlaceholderData'
  | 'isUserTouched';

/** Тип рабочего пространства фильтров; новые поля опциональны в интерфейсе для обратной совместимости тестовых моков. */
export type FilterWorkspaceState = Omit<FilterWorkspaceResult, FilterWorkspaceOptionalKeys> &
  Partial<Pick<FilterWorkspaceResult, FilterWorkspaceOptionalKeys>>;
