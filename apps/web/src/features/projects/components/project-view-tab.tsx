/* eslint-disable nodus-internal/max-lines-warn -- вкладка-список проекта #435: применение вида, несохранённые правки, сохранение и права — один поток состояния панели; таблицы сущностей вынесены в project-view-tables.tsx (#1076) */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ListExportColumn, SavedView, ViewSort } from '@nodus/contracts';
import { listsStrings, Permission } from '@nodus/contracts';
import { toast } from 'sonner';
import { Button } from '@nodus/ui/components/button';

import { useDebouncedValue } from '../../../shared/lib/use-debounced-value.js';
import { useNodeKinds } from '../../../shared/api/node-kinds.js';
import { useCustomFieldDefinitions } from '../../../shared/custom-fields/queries.js';
import {
  extractScopedTaskFilterParams,
  type ScopedTaskFilterParams,
} from '../../../shared/card-tabs/card-saved-view-queries.js';
import { CardTabToolbar } from '../../../shared/ui/entity-card/card-tab-toolbar.js';
import {
  buildClosedSliceTree,
  filterStateToFilterTree,
  filterTreeToFilterState,
  isComplexFilterTree,
  splitClosedSliceAndMainTree,
} from '../../../shared/views/filter-tree-codec.js';
import { FilterPanelExtSections } from '../../../shared/views/filter-panel-ext.js';
import { useFolderTableFields } from '../../../shared/views/folder-table-fields.js';
import type { FilterFieldDef } from '../../../shared/views/list-filters.js';
import {
  listEntityToCustomFieldModule,
  listFieldOfColumn,
  type ListExtParams,
} from '../../../shared/views/list-ext/list-ext-query.js';
import {
  persistablePredicates,
  sanitizeSavedViewExt,
  splitAttributeFilter,
  splitViewFilter,
} from '../../../shared/views/list-ext/list-ext-predicates.js';
import { predicatesToFilterState } from '../../../shared/views/list-ext/predicates-to-filter-state.js';
import {
  filledFieldOptions,
  groupFieldOptions,
  numericFieldOptions,
} from '../../../shared/views/list-ext/list-field-options.js';
import { useListExt } from '../../../shared/views/list-ext/use-list-ext.js';
import { useListExportAction } from '../../../shared/views/list-ext/use-list-export-action.js';
import {
  useCreateSavedView,
  useDeleteSavedView,
  useUpdateSavedView,
} from '../../../shared/views/list-ext/saved-views-api.js';
import { useLetterTableFields } from '../../../shared/views/letter-table-fields.js';
import { ListToolbar } from '../../../shared/views/list-toolbar.js';
import {
  TASK_EXCLUDE_FROM_SERVER_TREE,
  taskBuiltinPresets,
} from '../../../shared/views/task-filter-fields.js';
import { useTaskTableFields } from '../../../shared/views/task-table-fields.js';
import { useListToolbar } from '../../../shared/views/use-list-toolbar.js';
import { useViewFields } from '../../../shared/views/use-view-fields.js';
import { ViewSettings } from '../../../shared/views/view-settings.js';
import { useViewStore } from '../../../shared/views/view-store.js';
import { ProjectViewTabMenu } from './project-view-tab-menu.js';
import {
  ProjectViewFoldersTable,
  ProjectViewLettersTable,
  ProjectViewTasksTable,
} from './project-view-tables.js';
import { ProjectAddListTabDialog } from './project-add-list-tab-dialog.js';
import { startColumnsOf } from '../lib/view-tab-columns.js';
import { useFilterDefsOfEntity } from '../lib/view-tab-filter-defs.js';

/**
 * Вкладка-список карточки проекта (#435): сохранённая настройка рамки проекта
 * (общая проектная / личная / список типа по умолчанию) в виде строки
 * инструментов + канонической таблицы. Рамка проекта НЕ снимается: запрос
 * всегда идёт с projectId (условий projectId в панели нет), базовые предикаты
 * вида (например type_is «переработки») остаются поверх панельных правок —
 * панель только ДОБАВЛЯЕТ условия. Все три сущности — целиком сервер:
 * ext-конвейер с рамкой projectId держит строки, группы и итоги по всей
 * выборке (у писем — `?projectId=` в ext-списке).
 */
export function ProjectViewTab({
  projectId,
  view,
  canManage,
}: {
  projectId: string;
  view: SavedView;
  /** Руководство проекта: правит и удаляет ОБЩИЕ списки (права решает сервер). */
  canManage: boolean;
}) {
  // Кто правит этот список (#1076): личный — его автор (чужих личных сервер
  // не отдаёт), общий — руководство проекта; списки типов (#665) правятся в
  // «Процессах». Остальным — фильтр сессии и скрытие вкладки у себя («+»).
  const canEdit = view.level === 'personal' || (view.level === 'project' && canManage);
  const viewKey = `projects.view.${view.id}`;
  const { data: definitions } = useCustomFieldDefinitions(
    listEntityToCustomFieldModule(view.entity),
  );
  const { data: nodeKinds } = useNodeKinds();
  const { data: taskDefsForInd } = useCustomFieldDefinitions('task');
  const { data: regDefsForInd } = useCustomFieldDefinitions('registry');
  const folderIndicators = useMemo(
    () =>
      view.entity === 'folder' && nodeKinds
        ? nodeKinds.flatMap((k) => k.indicators ?? [])
        : undefined,
    [view.entity, nodeKinds],
  );
  const ancestorKindIds = useMemo(
    () =>
      view.entity === 'folder' && nodeKinds
        ? new Set(nodeKinds.filter((k) => k.archivedAt === null).map((k) => k.id))
        : undefined,
    [view.entity, nodeKinds],
  );
  const indicatorCfDefs = useMemo(
    () => [...(taskDefsForInd ?? []), ...(regDefsForInd ?? [])],
    [taskDefsForInd, regDefsForInd],
  );
  const definitionList = useMemo(() => definitions ?? [], [definitions]);
  const saved = useMemo(
    () => sanitizeSavedViewExt(view, definitionList, folderIndicators, ancestorKindIds),
    [view, definitionList, folderIndicators, ancestorKindIds],
  );
  const toolbar = useListToolbar(viewKey, view.entity === 'task' ? taskBuiltinPresets : []);
  const ext = useListExt();
  const search = useDebouncedValue(toolbar.query.trim(), 250);

  const savedRef = useRef(saved);
  savedRef.current = saved;
  const viewFilterRef = useRef(
    splitViewFilter(
      saved.filter,
      definitionList,
      folderIndicators,
      indicatorCfDefs,
      ancestorKindIds,
    ),
  );
  viewFilterRef.current = splitViewFilter(
    saved.filter,
    definitionList,
    folderIndicators,
    indicatorCfDefs,
    ancestorKindIds,
  );
  const savedSettingsKey = JSON.stringify([
    saved.filter,
    saved.filterTree ?? null,
    saved.sort,
    saved.group,
    saved.totals,
    saved.columns.map((column) => column.field),
  ]);
  const hasTree = Boolean(view.filterTree && view.filter.length === 0);
  const complexTree = hasTree && isComplexFilterTree(view.filterTree);
  const ancestorKey = ancestorKindIds ? [...ancestorKindIds].join(',') : '';
  const applyKey = `${view.id}|${savedSettingsKey}|${definitionList.map((d) => d.id).join(',')}|${(folderIndicators ?? []).map((i) => i.id).join(',')}|${ancestorKey}`;
  const fields = useFieldsOf(
    view.entity === 'letter' || view.entity === 'folder' ? view.entity : 'task',
  );
  const fieldsRef = useRef(fields);
  fieldsRef.current = fields;
  useEffect(() => {
    if (hasTree) {
      toolbar.setFilters(complexTree ? {} : filterTreeToFilterState(view.filterTree));
    } else {
      toolbar.setFilters(
        predicatesToFilterState(viewFilterRef.current.panel, {
          includeKind: view.entity === 'folder',
        }),
      );
    }
    ext.applyViewExt(savedRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- применение вида
  }, [applyKey]);

  // Колонки вида — стартовый состав (правки — шестерёнкой, в сессии); вид
  // без колонок — колонки по умолчанию (`startColumnsOf`, #1076). Сброс, а не
  // «не трогать»: хранилище видов переживает перезагрузку, и у списка,
  // открытого прежней версией, там осталось «все колонки скрыты».
  useEffect(() => {
    const order = startColumnsOf(savedRef.current.columns, fieldsRef.current);
    const store = useViewStore.getState();
    if (order) store.applyOrder(viewKey, order);
    else store.resetView(viewKey);
  }, [applyKey, viewKey]);

  const defs = useFilterDefsOfEntity(view.entity, projectId);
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
  const basePredicates = viewFilter.base;
  const persistedFilter = useMemo(
    () =>
      [
        ...basePredicates,
        ...persistablePredicates(
          toolbar.filters,
          definitionList,
          folderIndicators,
          indicatorCfDefs,
          ancestorKindIds,
        ),
      ].slice(0, 10),
    [
      basePredicates,
      toolbar.filters,
      definitionList,
      folderIndicators,
      indicatorCfDefs,
      ancestorKindIds,
    ],
  );
  // Для задач исключаем служебные ключи пресетов (`scope`, `role`, `overdue`, `portfolio`)
  // из `filterTree` — они уходят штатными query-параметрами `GET /tasks` (#1919).
  const taskSplitTree = useMemo(() => {
    if (!hasTree || view.entity !== 'task') return null;
    return splitClosedSliceAndMainTree(toolbar.filters, defs as readonly FilterFieldDef<never>[], {
      excludeFieldIds: TASK_EXCLUDE_FROM_SERVER_TREE,
    });
  }, [defs, hasTree, toolbar.filters, view.entity]);
  const panelTree = useMemo(() => {
    if (!hasTree) return null;
    if (view.entity === 'task' && taskSplitTree) {
      if (taskSplitTree.closedSliceDays !== null && !taskSplitTree.mainTree) {
        return buildClosedSliceTree(taskSplitTree.closedSliceDays);
      }
      return taskSplitTree.mainTree;
    }
    return filterStateToFilterTree(toolbar.filters, defs as FilterFieldDef<never>[]);
  }, [hasTree, toolbar.filters, defs, taskSplitTree, view.entity]);
  const taskFilter = useMemo<ScopedTaskFilterParams | undefined>(() => {
    if (view.entity !== 'task') return undefined;
    return extractScopedTaskFilterParams(
      toolbar.filters,
      taskSplitTree?.closedSliceDays ?? null,
      Boolean(taskSplitTree?.mainTree),
    );
  }, [taskSplitTree, toolbar.filters, view.entity]);
  const filterPredicates = persistedFilter;
  const dirty = hasTree
    ? JSON.stringify([
        complexTree ? (view.filterTree ?? null) : (panelTree ?? null),
        ext.sort,
        ext.group ?? null,
        ext.totals,
      ]) !==
      JSON.stringify([saved.filterTree ?? null, saved.sort, saved.group ?? null, saved.totals])
    : settingsKeyOf(persistedFilter, ext.sort, ext.group, ext.totals) !==
      settingsKeyOf(saved.filter, saved.sort, saved.group, saved.totals);
  const resetChanges = () => {
    if (hasTree) {
      toolbar.setFilters(complexTree ? {} : filterTreeToFilterState(view.filterTree));
    } else {
      toolbar.setFilters(
        predicatesToFilterState(viewFilter.panel, { includeKind: view.entity === 'folder' }),
      );
    }
    ext.applyViewExt(saved);
  };
  const clientDefs = useMemo(() => {
    if (hasTree) {
      return view.entity === 'task' ? defs.filter((def) => def.id === 'portfolio') : [];
    }
    const serverHandledTaskKeys =
      view.entity === 'task' ? new Set(['scope', 'role', 'overdue']) : new Set<string>();
    return defs.filter(
      (def) => !split.serverFieldIds.has(def.id) && !serverHandledTaskKeys.has(def.id),
    );
  }, [defs, hasTree, split.serverFieldIds, view.entity]);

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

  const groupFields = useMemo(
    () => groupFieldOptions(view.entity, definitionList, folderIndicators, nodeKinds),
    [view.entity, definitionList, folderIndicators, nodeKinds],
  );
  const numericFields = useMemo(
    () => numericFieldOptions(view.entity, definitionList, folderIndicators),
    [view.entity, definitionList, folderIndicators],
  );
  const filledFields = useMemo(
    () => filledFieldOptions(view.entity, definitionList, folderIndicators, nodeKinds),
    [view.entity, definitionList, folderIndicators, nodeKinds],
  );
  const exportCsv = useListExportAction(
    view.entity === 'task' ? Permission.TASK_EXPORT : undefined,
  );
  // Удаление списка — в его же панели (в меню «+» только видимость вкладок):
  // настройка живёт там, где настраивается.
  const deleteView = useDeleteSavedView();
  const restoreView = useCreateSavedView();
  // Удаление — после подтверждения, и всё равно с «Вернуть» в тосте: список
  // пересоздаётся тем же содержимым (новая вкладка у всех, кому доступен).
  const removeView = () =>
    deleteView.mutate(view.id, {
      onSuccess: () =>
        toast.success(listsStrings.tabs.deleted, {
          description: view.name,
          action: {
            label: listsStrings.tabs.restore,
            onClick: () =>
              restoreView.mutate(
                {
                  name: view.name,
                  entity: view.entity,
                  scope: { kind: 'project', projectId },
                  level: view.level === 'project' ? 'project' : 'personal',
                  ...(view.filterTree ? { filterTree: view.filterTree } : {}),
                  filter: view.filter,
                  sort: view.sort,
                  ...(view.group ? { group: view.group } : {}),
                  totals: view.totals,
                  columns: view.columns,
                },
                { onError: () => toast.error(listsStrings.tabs.restoreError) },
              ),
          },
        }),
      onError: () => toast.error(listsStrings.tabs.deleteError),
    });
  // Окно правки настроек (карандаш тулбара): те же разделы, что при создании.
  const [editOpen, setEditOpen] = useState(false);
  // Правка настроек созданного списка: текущее состояние панели (условия
  // базовые+панельные, сортировка, группировка, итоги) записывается в вид —
  // личную правит владелец, общую руководство (права решает сервер).
  const updateView = useUpdateSavedView();
  const saveChanges = () =>
    updateView.mutate(
      {
        id: view.id,
        body: {
          ...(hasTree && !complexTree
            ? { filter: [], filterTree: panelTree }
            : { filter: persistedFilter }),
          sort: ext.sort,
          // null — снять группировку: пропуск ключа означал бы «не трогать»,
          // и снятая группировка молча возвращалась при повторном открытии.
          group: ext.group ?? null,
          totals: ext.totals,
        },
      },
      {
        onSuccess: () => toast.success(listsStrings.tabs.changesSaved, { description: view.name }),
        onError: () => toast.error(listsStrings.tabs.saveChangesError),
      },
    );

  const { visibleFields } = useViewFields(viewKey, fields as never);
  const visibleColumns = useMemo<ListExportColumn[]>(() => {
    const active = visibleFields.length > 0 ? visibleFields : fields;
    return active.flatMap((field) => {
      const listField = listFieldOfColumn(field.id, view.entity);
      return listField === null ? [] : [{ field: listField as ListExportColumn['field'] }];
    });
  }, [visibleFields, fields, view.entity]);

  const serverSort: ViewSort | null = ext.sort[0]
    ? { field: ext.sort[0].field, dir: ext.sort[0].dir }
    : null;

  return (
    <div className="flex h-full flex-col">
      <CardTabToolbar>
        <ListToolbar
          className="min-w-0 flex-1 px-0"
          toolbar={toolbar}
          defs={defs as FilterFieldDef<never>[]}
          builtinPresets={view.entity === 'task' ? taskBuiltinPresets : []}
          ext={{
            sections: (
              <FilterPanelExtSections
                state={ext}
                groupFields={groupFields}
                numericFields={numericFields}
                filledFields={filledFields}
              />
            ),
            ...(exportCsv
              ? {
                  onExportCsv: () =>
                    void exportCsv({
                      entity: view.entity,
                      scope: { kind: 'project', projectId },
                      filter: hasTree ? [] : filterPredicates,
                      ...(hasTree && complexTree ? { viewId: view.id } : {}),
                      ...(hasTree && panelTree ? { filterTree: panelTree } : {}),
                      sort: ext.sort,
                      columns: visibleColumns,
                    }),
                }
              : {}),
            removedFieldIds: [...split.removedFieldIds],
            onReset: () => ext.reset(),
          }}
          right={
            <>
              {dirty && canEdit ? (
                <>
                  <Button type="button" variant="ghost" size="sm" onClick={resetChanges}>
                    {listsStrings.tabs.resetChanges}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={updateView.isPending}
                    title={listsStrings.tabs.saveChanges}
                    onClick={saveChanges}
                  >
                    {listsStrings.tabs.saveChangesShort}
                  </Button>
                </>
              ) : null}
              {dirty && !canEdit ? (
                <Button type="button" variant="ghost" size="sm" onClick={resetChanges}>
                  {listsStrings.tabs.resetChanges}
                </Button>
              ) : null}
              {canEdit ? (
                <ProjectViewTabMenu
                  view={view}
                  deleting={deleteView.isPending}
                  onEdit={() => setEditOpen(true)}
                  onDelete={removeView}
                />
              ) : null}
              <ViewSettings viewKey={viewKey} defs={fields} />
            </>
          }
        />
      </CardTabToolbar>
      <div className="min-h-0 flex-1">
        {view.entity === 'task' ? (
          <ProjectViewTasksTable
            projectId={projectId}
            search={search}
            extParams={extParams}
            taskFilter={taskFilter}
            viewKey={viewKey}
            serverSort={serverSort}
            ext={ext}
            clientDefs={clientDefs}
            filterState={toolbar.filters}
          />
        ) : view.entity === 'letter' ? (
          <ProjectViewLettersTable
            projectId={projectId}
            search={search}
            extParams={extParams}
            viewKey={viewKey}
            serverSort={serverSort}
            ext={ext}
            clientDefs={clientDefs}
            filterState={toolbar.filters}
          />
        ) : (
          <ProjectViewFoldersTable
            projectId={projectId}
            extParams={extParams}
            viewKey={viewKey}
            serverSort={serverSort}
            ext={ext}
            clientDefs={clientDefs}
            filterState={toolbar.filters}
          />
        )}
      </div>
      {/* Правка настроек списка: то же окно, что создание, с подставленными
          значениями; после PATCH рамка вкладок перечитается сама. */}
      <ProjectAddListTabDialog
        projectId={projectId}
        canManage={false}
        editView={view}
        open={editOpen}
        onOpenChange={setEditOpen}
        onSaved={() => undefined}
      />
    </div>
  );
}

/** Реестры колонок по сущности вкладки. */
function useFieldsOf(entity: 'task' | 'letter' | 'folder') {
  const taskFields = useTaskTableFields({ projectVisible: false });
  const letterFields = useLetterTableFields({});
  const folderFields = useFolderTableFields();
  return entity === 'task' ? taskFields : entity === 'letter' ? letterFields : folderFields;
}

/** Ключ сравнения настроек вида (#1076): порядок условий не важен — иначе
 *  открытый без правок список считался бы изменённым. */
function settingsKeyOf(
  filter: readonly unknown[],
  sort: readonly unknown[],
  group: unknown,
  totals: readonly unknown[],
): string {
  return JSON.stringify([
    filter.map((predicate) => JSON.stringify(predicate)).sort(),
    sort,
    group ?? null,
    totals,
  ]);
}
