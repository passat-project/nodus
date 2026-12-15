import { useCallback } from 'react';
import type {
  CreateSavedViewBody,
  FilterGroup,
  ListEntity,
  ListGroup,
  ListSort,
  ListTotal,
  ListViewColumn,
  PinRef,
  SavedView,
  UpdateSavedViewBody,
} from '@nodus/contracts';

import {
  useApplyCompanyFilterDefaults,
  useCreateSavedView,
  useDeleteSavedView,
  useUpdateSavedView,
  useUpsertFilterPrefs,
} from './list-ext/saved-views-api.js';
import type { FilterState } from './list-filters.js';
import type { FilterColumnsBridge, FilterExtBridge } from './use-filter-workspace.js';

/**
 * Хук серверных мутаций рабочего пространства фильтров (#1319):
 * управление видимыми полями, скрепкой по умолчанию, сохранением/удалением
 * представлений и админской командой «Применить для всех».
 */
export function useFilterWorkspaceMutations({
  viewKey,
  entity,
  projectId,
  registryId,
  views,
  effectivePin,
  activeViewId,
  activeBuiltinId,
  visibleFieldIds,
  fullTree,
  columnsBridge,
  extBridge,
  setFilter,
  setActiveViewId,
  setActiveBuiltinId,
  restoreBaseColumnsIfNeeded,
}: {
  viewKey: string;
  entity: ListEntity;
  projectId?: string;
  registryId?: string;
  views: readonly SavedView[];
  effectivePin: PinRef | null;
  activeViewId: string | null;
  activeBuiltinId: string | null;
  visibleFieldIds: readonly string[];
  fullTree: FilterGroup | null;
  columnsBridge?: FilterColumnsBridge;
  extBridge?: FilterExtBridge;
  setFilter: (id: string, value: FilterState[string]) => void;
  setActiveViewId: (id: string | null) => void;
  setActiveBuiltinId: (id: string | null) => void;
  restoreBaseColumnsIfNeeded: () => void;
}) {
  const createMutation = useCreateSavedView();
  const updateMutation = useUpdateSavedView();
  const deleteMutation = useDeleteSavedView();
  const prefsMutation = useUpsertFilterPrefs();
  const applyForAllMutation = useApplyCompanyFilterDefaults();

  /** Сохраняет список видимых полей быстрого поповера в предпочтениях пользователя. */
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

  /** Добавляет поле в список видимых полей быстрого поповера. */
  const addVisibleField = useCallback(
    (fieldId: string) => {
      if (!visibleFieldIds.includes(fieldId)) setVisibleFields([...visibleFieldIds, fieldId]);
    },
    [setVisibleFields, visibleFieldIds],
  );

  /** Скрывает поле из быстрого поповера и очищает его активное значение. */
  const hideVisibleField = useCallback(
    (fieldId: string) => {
      setVisibleFields(visibleFieldIds.filter((id) => id !== fieldId));
      setFilter(fieldId, undefined);
    },
    [setFilter, setVisibleFields, visibleFieldIds],
  );

  /** Переключает закреплённый по умолчанию фильтр или пресет. */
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

  /** Создаёт новое сохранённое представление на сервере и активирует его. */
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
      const tree = opts.treeOverride !== undefined ? opts.treeOverride : fullTree;
      const scope = projectId
        ? ({ kind: 'project', projectId } as const)
        : registryId
          ? ({ kind: 'registry', registryId } as const)
          : ({ kind: 'journal', viewKey } as const);
      // В журнале `forAll` создаёт общий фильтр компании, в проекте — проектный, в реестре — личный.
      const level =
        opts.forAll && scope.kind === 'journal'
          ? 'company'
          : opts.forAll && scope.kind === 'project'
            ? 'project'
            : 'personal';
      const body: CreateSavedViewBody = {
        name: opts.name.trim(),
        entity,
        scope,
        level,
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
      fullTree,
      projectId,
      registryId,
      setActiveBuiltinId,
      setActiveViewId,
      viewKey,
    ],
  );

  /** Обновляет существующее сохранённое представление. */
  const updateFilter = useCallback(
    async (id: string, patch: UpdateSavedViewBody) =>
      updateMutation.mutateAsync({ id, body: patch }),
    [updateMutation],
  );

  /** Удаляет сохранённое представление и при необходимости откатывает колонки. */
  const deleteFilter = useCallback(
    async (id: string) => {
      await deleteMutation.mutateAsync(id);
      if (activeViewId === id) {
        restoreBaseColumnsIfNeeded();
        setActiveViewId(null);
      }
    },
    [activeViewId, deleteMutation, restoreBaseColumnsIfNeeded, setActiveViewId],
  );

  /** Применяет текущий фильтр и/или набор видимых полей по умолчанию для всех сотрудников. */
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
        visibleFields: opts.applyVisibleFields ? [...visibleFieldIds] : null,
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

  return {
    setVisibleFields,
    addVisibleField,
    hideVisibleField,
    togglePinRef,
    saveFilter,
    updateFilter,
    deleteFilter,
    applyDefaultsForAll,
  };
}
