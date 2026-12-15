import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BUILTIN_TASK_RECENT_14D_ID,
  builtinFilterTreeById,
  effectiveFilterTree,
  systemBuiltinDefaultForViewKey,
  type CreateSavedViewBody,
  type FilterGroup,
  type ListEntity,
  type ListGroup,
  type ListSort,
  type ListTotal,
  type ListViewColumn,
  type PinRef,
  type SavedView,
  type UpdateSavedViewBody,
} from '@nodus/contracts';

import { getCurrentUserId } from '../lib/current-user-id.js';
import {
  CLOSED_SLICE_FIELD_ID,
  filterTreeToFilterState,
  isComplexFilterTree,
} from './filter-tree-codec.js';
import {
  computeInitialFilterState,
  computeServerFilterState,
  computeVisibleFieldIds,
  readCachedWorkspace,
  writeCachedWorkspace,
} from './filter-workspace-helpers.js';
import { isActiveFilter, type FilterFieldDef, type FilterState } from './list-filters.js';
import {
  useApplyCompanyFilterDefaults,
  useCreateSavedView,
  useDeleteSavedView,
  useFilterWorkspaceQuery,
  useUpdateSavedView,
  useUpsertFilterPrefs,
} from './list-ext/saved-views-api.js';
import type { FilterPreset } from './use-list-toolbar.js';

/** Колбэки синхронизации колонок таблицы с фильтрами, у которых `includeColumns === true` (C8). */
export interface FilterColumnsBridge {
  snapshotColumns: () => string[];
  applyColumns: (fieldIds: readonly string[]) => void;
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
}) {
  const userId = getCurrentUserId();
  const cachedInitial = useMemo(() => readCachedWorkspace(userId, viewKey), [userId, viewKey]);

  const workspaceQuery = useFilterWorkspaceQuery({
    viewKey,
    entity,
    projectId,
    registryId,
    initialData: cachedInitial,
  });

  const createMutation = useCreateSavedView();
  const updateMutation = useUpdateSavedView();
  const deleteMutation = useDeleteSavedView();
  const prefsMutation = useUpsertFilterPrefs();
  const applyForAllMutation = useApplyCompanyFilterDefaults();

  const workspace = workspaceQuery.data;
  const views = useMemo(() => workspace?.views ?? [], [workspace?.views]);
  const effectivePin = workspace?.effectivePin ?? null;
  const canManageCompanyDefaults = workspace?.canManageCompanyDefaults ?? false;

  useEffect(() => {
    if (workspace) writeCachedWorkspace(userId, viewKey, workspace);
  }, [userId, viewKey, workspace]);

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

  const restoreBaseColumnsIfNeeded = useCallback(() => {
    if (baseColumnsRef.current && columnsBridge) {
      columnsBridge.applyColumns(baseColumnsRef.current);
      baseColumnsRef.current = null;
    }
  }, [columnsBridge]);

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

  const resetAll = useCallback(() => {
    restoreBaseColumnsIfNeeded();
    setActiveViewId(null);
    setActiveBuiltinId(null);
    setAdvancedTree(null);
    setFiltersState({});
    if (extBridge) extBridge.resetExt();
  }, [extBridge, restoreBaseColumnsIfNeeded]);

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

  const serverFilter = useMemo(
    () =>
      computeServerFilterState({
        advancedTree,
        activeViewId,
        filters,
        defs,
        excludeFromServerTree,
        fieldKeyMap,
      }),
    [activeViewId, advancedTree, defs, excludeFromServerTree, fieldKeyMap, filters],
  );

  const visibleFieldIds = useMemo(
    () => computeVisibleFieldIds(defs, workspace?.effectiveVisibleFields, defaultVisibleFields),
    [defaultVisibleFields, defs, workspace?.effectiveVisibleFields],
  );

  const setVisibleFields = useCallback(
    (nextFields: string[]) => {
      prefsMutation.mutate({
        viewKey,
        body: {
          entity,
          ...(projectId ? { projectId } : {}),
          ...(registryId ? { registryId } : {}),
          visibleFields: nextFields,
        },
      });
    },
    [entity, prefsMutation, projectId, registryId, viewKey],
  );

  const addVisibleField = useCallback(
    (fieldId: string) => {
      if (!visibleFieldIds.includes(fieldId)) setVisibleFields([...visibleFieldIds, fieldId]);
    },
    [setVisibleFields, visibleFieldIds],
  );

  const hideVisibleField = useCallback(
    (fieldId: string) => {
      setVisibleFields(visibleFieldIds.filter((id) => id !== fieldId));
      setFilter(fieldId, undefined);
    },
    [setFilter, setVisibleFields, visibleFieldIds],
  );

  const togglePinRef = useCallback(
    (ref: PinRef) => {
      const isSame =
        effectivePin?.kind === ref.kind &&
        ((ref.kind === 'view' &&
          effectivePin.kind === 'view' &&
          ref.viewId === effectivePin.viewId) ||
          (ref.kind === 'builtin' &&
            effectivePin.kind === 'builtin' &&
            ref.builtinId === effectivePin.builtinId));
      prefsMutation.mutate({
        viewKey,
        body: {
          entity,
          ...(projectId ? { projectId } : {}),
          ...(registryId ? { registryId } : {}),
          pinned: isSame ? null : ref,
        },
      });
    },
    [effectivePin, entity, prefsMutation, projectId, registryId, viewKey],
  );

  const saveFilter = useCallback(
    async (opts: {
      name: string;
      includeColumns?: boolean;
      forAll?: boolean;
      treeOverride?: FilterGroup | null;
      extOverride?: {
        sort: ListSort[];
        group?: ListGroup;
        totals: ListTotal[];
        columns: ListViewColumn[];
      };
    }) => {
      const extSnap = opts.extOverride ?? extBridge?.getExtSnapshot();
      const tree = opts.treeOverride !== undefined ? opts.treeOverride : serverFilter.fullTree;
      const body: CreateSavedViewBody = {
        name: opts.name.trim(),
        entity,
        scope: projectId
          ? { kind: 'project', projectId }
          : registryId
            ? { kind: 'registry', registryId }
            : { kind: 'journal', viewKey },
        level: opts.forAll ? 'company' : 'personal',
        filter: [],
        ...(tree ? { filterTree: tree } : {}),
        includeColumns: opts.includeColumns ?? false,
        sort: extSnap?.sort ?? [],
        ...(extSnap?.group ? { group: extSnap.group } : {}),
        totals: extSnap?.totals ?? [],
        columns:
          opts.includeColumns && columnsBridge
            ? columnsBridge
                .snapshotColumns()
                .map((field) => ({ field: field as ListViewColumn['field'] }))
            : (extSnap?.columns ?? []),
      };
      const created = await createMutation.mutateAsync(body);
      setActiveViewId(created.id);
      setActiveBuiltinId(null);
      return created;
    },
    [
      columnsBridge,
      createMutation,
      entity,
      extBridge,
      projectId,
      registryId,
      serverFilter.fullTree,
      viewKey,
    ],
  );

  const updateFilter = useCallback(
    async (id: string, patch: UpdateSavedViewBody) =>
      updateMutation.mutateAsync({ id, body: patch }),
    [updateMutation],
  );

  const deleteFilter = useCallback(
    async (id: string) => {
      await deleteMutation.mutateAsync(id);
      if (activeViewId === id) {
        restoreBaseColumnsIfNeeded();
        setActiveViewId(null);
      }
    },
    [activeViewId, deleteMutation, restoreBaseColumnsIfNeeded],
  );

  const applyDefaultsForAll = useCallback(
    async (opts: { applyDefaultFilter: boolean; applyVisibleFields: boolean }) => {
      const activeView = views.find((v) => v.id === activeViewId);
      return applyForAllMutation.mutateAsync({
        viewKey,
        entity,
        ...(projectId ? { projectId } : {}),
        ...(registryId ? { registryId } : {}),
        applyDefaultFilter: opts.applyDefaultFilter,
        defaultViewId: activeView?.level === 'company' ? activeView.id : null,
        defaultBuiltinId: activeView?.level === 'company' ? null : activeBuiltinId,
        applyVisibleFields: opts.applyVisibleFields,
        visibleFields: opts.applyVisibleFields ? visibleFieldIds : null,
      });
    },
    [
      activeBuiltinId,
      activeViewId,
      applyForAllMutation,
      entity,
      projectId,
      registryId,
      viewKey,
      views,
      visibleFieldIds,
    ],
  );

  const pinnedId =
    effectivePin?.kind === 'view'
      ? effectivePin.viewId
      : effectivePin?.kind === 'builtin'
        ? effectivePin.builtinId
        : undefined;

  return {
    query,
    setQuery,
    filters,
    setFilter,
    setFilters,
    resetAll,
    presets: [] as FilterPreset[],
    pinnedId,
    savePreset: (name: string) => {
      void saveFilter({ name });
    },
    deletePreset: (id: string) => {
      void deleteFilter(id);
    },
    togglePin: (id: string) => {
      togglePinRef(
        views.some((v) => v.id === id)
          ? { kind: 'view', viewId: id }
          : { kind: 'builtin', builtinId: id },
      );
    },
    viewKey,
    entity,
    views,
    effectivePin,
    activeViewId,
    activeBuiltinId,
    advancedTree,
    hasComplexTree: isComplexFilterTree(advancedTree),
    serverFilter,
    visibleFieldIds,
    addVisibleField,
    hideVisibleField,
    setVisibleFields,
    applySavedView,
    applyBuiltin,
    applyAdvancedTree,
    togglePinRef,
    saveFilter,
    updateFilter,
    deleteFilter,
    applyDefaultsForAll,
    canManageCompanyDefaults,
    advancedEnabled,
    isLoadingWorkspace: workspaceQuery.isPending && !workspace,
  };
}

export type FilterWorkspaceState = ReturnType<typeof useFilterWorkspace>;
