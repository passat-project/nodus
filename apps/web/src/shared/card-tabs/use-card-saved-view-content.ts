import { useEffect, useMemo, useRef } from 'react';
import type { ListViewColumn, SavedView, ViewSort } from '@nodus/contracts';

import { useCustomFieldDefinitions } from '../custom-fields/queries.js';
import { useDebouncedValue } from '../lib/use-debounced-value.js';
import {
  buildClosedSliceTree,
  filterStateToFilterTree,
  filterTreeToFilterState,
  isComplexFilterTree,
  splitClosedSliceAndMainTree,
} from '../views/filter-tree-codec.js';
import { useFolderTableFields } from '../views/folder-table-fields.js';
import { useLetterFilterDefs } from '../views/use-letter-filter-defs.js';
import { useLetterTableFields } from '../views/letter-table-fields.js';
import {
  persistablePredicates,
  sanitizeSavedViewExt,
  splitAttributeFilter,
  splitViewFilter,
} from '../views/list-ext/list-ext-predicates.js';
import { listFieldOfColumn, type ListExtParams } from '../views/list-ext/list-ext-query.js';
import {
  filledFieldOptions,
  groupFieldOptions,
  numericFieldOptions,
} from '../views/list-ext/list-field-options.js';
import { predicatesToFilterState } from '../views/list-ext/predicates-to-filter-state.js';
import { useListExportAction } from '../views/list-ext/use-list-export-action.js';
import { useListExt } from '../views/list-ext/use-list-ext.js';
import type { FilterFieldDef } from '../views/list-filters.js';
import {
  TASK_EXCLUDE_FROM_SERVER_TREE,
  taskBuiltinPresets,
  useTaskFilterDefs,
} from '../views/task-filter-fields.js';
import { useTaskTableFields } from '../views/task-table-fields.js';
import { useListToolbar } from '../views/use-list-toolbar.js';
import { useViewFields } from '../views/use-view-fields.js';
import { useViewStore } from '../views/view-store.js';
import type { ScopedTaskFilterParams } from './card-saved-view-queries.js';
import { useCardFolderListMeta } from './use-card-folder-filters.js';

/** Параметры подготовки состояния сохранённого списка в рамке карточки (#637). */
export interface UseCardSavedViewContentParams {
  view: SavedView;
  scope: 'folder' | 'project';
  projectId: string | null;
  nodeId: string | null;
}

/**
 * Хук подготовки фильтров, полей, колонок и параметров расширенного списка
 * для вкладки сохранённого представления в карточке проекта/папки (#637).
 */
export function useCardSavedViewContent({
  view,
  scope,
  projectId,
  nodeId,
}: UseCardSavedViewContentParams) {
  /** Ключ изоляции локальных настроек тулбара и колонок для конкретной карточки. */
  const viewKey = `card.view.${view.id}.${scope}.${projectId ?? 'none'}.${nodeId ?? 'none'}`;
  /** Нормализованный тип сущности сохранённого вида. */
  const entity: 'task' | 'letter' | 'folder' =
    view.entity === 'letter' || view.entity === 'folder' ? view.entity : 'task';
  const { data: definitions } = useCustomFieldDefinitions(entity === 'folder' ? 'node' : entity);
  const definitionList = useMemo(() => definitions ?? [], [definitions]);
  const {
    nodeKinds,
    folderIndicators,
    ancestorKindIds,
    indicatorCfDefs,
    filterDefs: folderFilterDefs,
  } = useCardFolderListMeta(entity === 'folder', projectId);
  const saved = useMemo(
    () => sanitizeSavedViewExt(view, definitionList, folderIndicators, ancestorKindIds),
    [view, definitionList, folderIndicators, ancestorKindIds],
  );

  const toolbar = useListToolbar(viewKey, entity === 'task' ? taskBuiltinPresets : []);
  const ext = useListExt();
  const search = useDebouncedValue(toolbar.query.trim(), 250);

  const taskFields = useTaskTableFields({ projectVisible: false });
  const letterFields = useLetterTableFields({});
  const folderFields = useFolderTableFields();
  const fields = entity === 'task' ? taskFields : entity === 'letter' ? letterFields : folderFields;

  const taskFilterDefs = useTaskFilterDefs({ projectVisible: false, deciderVisible: true });
  const letterFilterDefs = useLetterFilterDefs({
    projectVisible: !projectId,
    enabled: entity === 'letter',
  });
  const filterDefs =
    entity === 'task' ? taskFilterDefs : entity === 'letter' ? letterFilterDefs : folderFilterDefs;

  const savedRef = useRef(saved);
  savedRef.current = saved;
  const viewFilter = useMemo(
    () =>
      splitViewFilter(
        saved.filter,
        definitionList,
        folderIndicators,
        indicatorCfDefs,
        ancestorKindIds,
      ),
    [saved.filter, definitionList, folderIndicators, indicatorCfDefs, ancestorKindIds],
  );
  const viewFilterRef = useRef(viewFilter);
  viewFilterRef.current = viewFilter;
  const fieldsRef = useRef(fields);
  fieldsRef.current = fields;

  const hasTree = Boolean(view.filterTree && view.filter.length === 0);
  const complexTree = hasTree && isComplexFilterTree(view.filterTree);

  const ancestorKey = ancestorKindIds ? [...ancestorKindIds].join(',') : '';
  const applyKey = `${view.id}|${definitionList.map((d) => d.id).join(',')}|${(folderIndicators ?? []).map((i) => i.id).join(',')}|${ancestorKey}`;
  useEffect(() => {
    if (hasTree) {
      toolbar.setFilters(complexTree ? {} : filterTreeToFilterState(view.filterTree));
    } else {
      toolbar.setFilters(
        predicatesToFilterState(viewFilterRef.current.panel, { includeKind: entity === 'folder' }),
      );
    }
    ext.applyViewExt(savedRef.current);
    const known = new Set(fieldsRef.current.map((f) => f.id));
    if (savedRef.current.columns.some((c) => known.has(c.field))) {
      const visible = new Set<string>(savedRef.current.columns.map((c) => c.field));
      const order = [
        ...savedRef.current.columns.flatMap((c) => (known.has(c.field) ? [c.field] : [])),
        ...fieldsRef.current.map((f) => f.id).filter((id) => !visible.has(id)),
      ].map((id) => ({ id, visible: visible.has(id) }));
      useViewStore.getState().applyOrder(viewKey, order);
    } else {
      useViewStore.getState().resetView(viewKey);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- применение настроек вида
  }, [applyKey, viewKey]);

  const split = useMemo(
    () =>
      splitAttributeFilter(
        toolbar.filters,
        definitionList,
        folderIndicators,
        indicatorCfDefs,
        ancestorKindIds,
      ),
    [toolbar.filters, definitionList, folderIndicators, indicatorCfDefs, ancestorKindIds],
  );
  const filterPredicates = useMemo(
    () =>
      [
        ...viewFilter.base,
        ...persistablePredicates(
          toolbar.filters,
          definitionList,
          folderIndicators,
          indicatorCfDefs,
          ancestorKindIds,
        ),
      ].slice(0, 10),
    [
      viewFilter.base,
      toolbar.filters,
      definitionList,
      folderIndicators,
      indicatorCfDefs,
      ancestorKindIds,
    ],
  );
  // Для задач исключаем служебные ключи пресетов (`scope`, `role`, `overdue`, `portfolio`)
  // из `filterTree` — они передаются штатными query-параметрами `GET /tasks` (#1919).
  const taskSplitTree = useMemo(() => {
    if (!hasTree || entity !== 'task') return null;
    return splitClosedSliceAndMainTree(
      toolbar.filters,
      filterDefs as readonly FilterFieldDef<never>[],
      {
        excludeFieldIds: TASK_EXCLUDE_FROM_SERVER_TREE,
      },
    );
  }, [entity, filterDefs, hasTree, toolbar.filters]);
  const panelTree = useMemo(() => {
    if (!hasTree) return null;
    if (entity === 'task' && taskSplitTree) {
      if (taskSplitTree.closedSliceDays !== null && !taskSplitTree.mainTree) {
        return buildClosedSliceTree(taskSplitTree.closedSliceDays);
      }
      return taskSplitTree.mainTree;
    }
    return filterStateToFilterTree(toolbar.filters, filterDefs as readonly FilterFieldDef<never>[]);
  }, [entity, filterDefs, hasTree, taskSplitTree, toolbar.filters]);
  const taskFilter = useMemo<ScopedTaskFilterParams | undefined>(() => {
    if (entity !== 'task') return undefined;
    const rawScope = toolbar.filters.scope;
    const mode =
      rawScope === 'my_actions' || rawScope === 'my_overdue' || rawScope === 'all'
        ? rawScope
        : undefined;
    const rawRole = toolbar.filters.role;
    const role =
      rawRole === 'assignee' ||
      rawRole === 'creator' ||
      rawRole === 'coexecutor' ||
      rawRole === 'observer' ||
      rawRole === 'decider'
        ? rawRole
        : rawRole === 'participant'
          ? 'coexecutor'
          : undefined;
    const overdue = toolbar.filters.overdue === 'yes' ? true : undefined;
    const recentClosedDays =
      taskSplitTree && taskSplitTree.closedSliceDays !== null && taskSplitTree.mainTree
        ? taskSplitTree.closedSliceDays
        : undefined;
    if (!mode && !role && !overdue && !recentClosedDays) return undefined;
    return {
      ...(mode ? { mode } : {}),
      ...(role ? { role } : {}),
      ...(overdue ? { overdue } : {}),
      ...(recentClosedDays ? { recentClosedDays } : {}),
    };
  }, [entity, taskSplitTree, toolbar.filters.overdue, toolbar.filters.role, toolbar.filters.scope]);
  const extParams = useMemo<ListExtParams>(
    () =>
      hasTree
        ? {
            ...ext.params,
            filter: [],
            ...(complexTree ? { viewId: view.id } : {}),
            ...(panelTree ? { filterTree: panelTree } : {}),
          }
        : { ...ext.params, filter: filterPredicates },
    [complexTree, ext.params, filterPredicates, hasTree, panelTree, view.id],
  );
  const clientDefs = useMemo(() => {
    if (hasTree) {
      // `scope`/`role`/`overdue` выполняются на сервере; из клиентских оставляем только `portfolio`.
      return entity === 'task' ? filterDefs.filter((def) => def.id === 'portfolio') : [];
    }
    const serverHandledTaskKeys =
      entity === 'task' ? new Set(['scope', 'role', 'overdue']) : new Set<string>();
    return filterDefs.filter(
      (def) => !split.serverFieldIds.has(def.id) && !serverHandledTaskKeys.has(def.id),
    );
  }, [entity, filterDefs, hasTree, split.serverFieldIds]);
  const groupFields = useMemo(
    () => groupFieldOptions(entity, definitionList, folderIndicators, nodeKinds),
    [entity, definitionList, folderIndicators, nodeKinds],
  );
  const numericFields = useMemo(
    () => numericFieldOptions(entity, definitionList, folderIndicators),
    [entity, definitionList, folderIndicators],
  );
  const filledFields = useMemo(
    () => filledFieldOptions(entity, definitionList, folderIndicators, nodeKinds),
    [entity, definitionList, folderIndicators, nodeKinds],
  );
  const exportCsv = useListExportAction();
  const { visibleFields } = useViewFields(viewKey, fields as never);
  const visibleColumns = useMemo(() => {
    const active = visibleFields.length > 0 ? visibleFields : fields;
    return active.flatMap((field) => {
      const listField = listFieldOfColumn(field.id, entity);
      return listField === null ? [] : [{ field: listField as ListViewColumn['field'] }];
    });
  }, [visibleFields, fields, entity]);
  /** Текущая серверная сортировка из расширенных параметров списка. */
  const serverSort: ViewSort | null = ext.sort[0]
    ? { field: ext.sort[0].field, dir: ext.sort[0].dir }
    : null;

  return {
    viewKey,
    entity,
    toolbar,
    ext,
    search,
    fields,
    filterDefs,
    hasTree,
    complexTree,
    split,
    filterPredicates,
    panelTree,
    taskFilter,
    extParams,
    clientDefs,
    groupFields,
    numericFields,
    filledFields,
    exportCsv,
    visibleColumns,
    serverSort,
  };
}
