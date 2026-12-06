import { useEffect, useMemo, useRef } from 'react';
import { BookMarked } from 'lucide-react';
import { ui, type LetterListItem, type SavedView, type ViewSort } from '@nodus/contracts';
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@nodus/ui/components/empty';
import { Spinner } from '@nodus/ui/components/spinner';

import { useCustomFieldFilterDefs } from '../custom-fields/filter-defs.js';
import { customFieldValuesOf, useCustomFieldDefinitions } from '../custom-fields/queries.js';
import { useDebouncedValue } from '../lib/use-debounced-value.js';
import { CardTabToolbar } from '../ui/entity-card/card-tab-toolbar.js';
import { FilterPanelExtSections } from '../views/filter-panel-ext.js';
import { useFolderTableFields } from '../views/folder-table-fields.js';
import { useLetterFilterDefs } from '../views/letter-filter-fields.js';
import { useLetterTableFields } from '../views/letter-table-fields.js';
import {
  persistablePredicates,
  sanitizeSavedViewExt,
  splitAttributeFilter,
  splitViewFilter,
} from '../views/list-ext/list-ext-predicates.js';
import type { ListExtParams } from '../views/list-ext/list-ext-query.js';
import { groupFieldOptions, numericFieldOptions } from '../views/list-ext/list-field-options.js';
import { predicatesToFilterState } from '../views/list-ext/predicates-to-filter-state.js';
import { useSavedView } from '../views/list-ext/saved-views-api.js';
import { useListExt } from '../views/list-ext/use-list-ext.js';
import type { FilterFieldDef } from '../views/list-filters.js';
import { ListToolbar } from '../views/list-toolbar.js';
import { taskBuiltinPresets, useTaskFilterDefs } from '../views/task-filter-fields.js';
import { useTaskTableFields } from '../views/task-table-fields.js';
import { useListToolbar } from '../views/use-list-toolbar.js';
import { ViewSettings } from '../views/view-settings.js';
import { useViewStore } from '../views/view-store.js';
import {
  ScopedFoldersTable,
  ScopedLettersTable,
  ScopedTasksTable,
} from './card-saved-view-tables.js';

/** Пропсы вкладки сохранённого списка в принудительной рамке места (#637). */
export interface CardSavedViewTabProps {
  viewId: string;
  scope: 'folder' | 'project';
  projectId?: string | null;
  nodeId?: string | null;
}

/**
 * Вкладка «Сохранённый список» (#637): загружает `SavedView` по `viewId` и
 * рендерит каноническую таблицу внутри неснимаемой рамки проекта/папки.
 */
export function CardSavedViewTab({ viewId, scope, projectId, nodeId }: CardSavedViewTabProps) {
  const { data: view, isLoading, isError } = useSavedView(viewId);

  if (isLoading) {
    return (
      <div className="grid h-full place-items-center bg-card p-6">
        <Spinner className="size-5" />
      </div>
    );
  }
  if (isError || !view || view.entity === 'registry_row') {
    return (
      <div className="flex h-full items-center justify-center bg-card p-6">
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <BookMarked strokeWidth={1.75} />
            </EmptyMedia>
            <EmptyTitle>{ui.cardSourceTabs.savedViewUnavailable}</EmptyTitle>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }

  return (
    <CardSavedViewContent
      view={view}
      scope={scope}
      projectId={projectId ?? null}
      nodeId={scope === 'folder' ? (nodeId ?? null) : null}
    />
  );
}

/** Содержимое загруженного сохранённого списка: тулбар `CardTabToolbar` + таблица сущности. */
function CardSavedViewContent({
  view,
  scope,
  projectId,
  nodeId,
}: {
  view: SavedView;
  scope: 'folder' | 'project';
  projectId: string | null;
  nodeId: string | null;
}) {
  const viewKey = `card.view.${view.id}.${scope}.${projectId ?? 'none'}.${nodeId ?? 'none'}`;
  const entity = view.entity === 'letter' || view.entity === 'folder' ? view.entity : 'task';
  const { data: definitions } = useCustomFieldDefinitions(entity === 'folder' ? 'node' : entity);
  const definitionList = useMemo(() => definitions ?? [], [definitions]);
  const saved = useMemo(() => sanitizeSavedViewExt(view, definitionList), [view, definitionList]);

  const toolbar = useListToolbar(viewKey, entity === 'task' ? taskBuiltinPresets : []);
  const ext = useListExt();
  const search = useDebouncedValue(toolbar.query.trim(), 250);

  const taskFields = useTaskTableFields({ projectVisible: false });
  const letterFields = useLetterTableFields({});
  const folderFields = useFolderTableFields();
  const fields = entity === 'task' ? taskFields : entity === 'letter' ? letterFields : folderFields;

  const taskFilterDefs = useTaskFilterDefs({ projectVisible: false });
  const letterFilterDefs = useLetterFilterDefs([] as LetterListItem[], {});
  const folderFilterDefs = useCustomFieldFilterDefs('node', customFieldValuesOf);
  const filterDefs =
    entity === 'task' ? taskFilterDefs : entity === 'letter' ? letterFilterDefs : folderFilterDefs;

  const savedRef = useRef(saved);
  savedRef.current = saved;
  const viewFilter = useMemo(
    () => splitViewFilter(saved.filter, definitionList),
    [saved.filter, definitionList],
  );
  const viewFilterRef = useRef(viewFilter);
  viewFilterRef.current = viewFilter;
  const fieldsRef = useRef(fields);
  fieldsRef.current = fields;

  const applyKey = `${view.id}|${definitionList.map((d) => d.id).join(',')}`;
  useEffect(() => {
    toolbar.setFilters(predicatesToFilterState(viewFilterRef.current.panel));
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
    () => splitAttributeFilter(toolbar.filters, definitionList),
    [toolbar.filters, definitionList],
  );
  const filterPredicates = useMemo(
    () =>
      [...viewFilter.base, ...persistablePredicates(toolbar.filters, definitionList)].slice(0, 10),
    [viewFilter.base, toolbar.filters, definitionList],
  );
  const extParams = useMemo<ListExtParams>(
    () => ({ ...ext.params, filter: filterPredicates }),
    [ext.params, filterPredicates],
  );
  const clientDefs = useMemo(
    () => filterDefs.filter((def) => !split.serverFieldIds.has(def.id)),
    [filterDefs, split.serverFieldIds],
  );
  const groupFields = useMemo(
    () => groupFieldOptions(entity, definitionList),
    [entity, definitionList],
  );
  const numericFields = useMemo(
    () => numericFieldOptions(entity, definitionList),
    [entity, definitionList],
  );
  const serverSort: ViewSort | null = ext.sort[0]
    ? { field: ext.sort[0].field, dir: ext.sort[0].dir }
    : null;

  return (
    <div className="flex h-full min-h-0 flex-col bg-card">
      <CardTabToolbar>
        <ListToolbar
          className="min-w-0 flex-1 px-0"
          toolbar={toolbar}
          defs={filterDefs as FilterFieldDef<never>[]}
          builtinPresets={entity === 'task' ? taskBuiltinPresets : []}
          ext={{
            sections: (
              <FilterPanelExtSections
                state={ext}
                groupFields={groupFields}
                numericFields={numericFields}
              />
            ),
            removedFieldIds: [...split.removedFieldIds],
            onReset: () => ext.reset(),
          }}
          right={<ViewSettings viewKey={viewKey} defs={fields} />}
        />
      </CardTabToolbar>
      <div className="min-h-0 flex-1">
        {entity === 'task' ? (
          <ScopedTasksTable
            projectId={projectId}
            nodeId={nodeId}
            search={search}
            extParams={extParams}
            viewKey={viewKey}
            serverSort={serverSort}
            ext={ext}
            clientDefs={clientDefs}
            filterState={toolbar.filters}
          />
        ) : entity === 'letter' ? (
          <ScopedLettersTable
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
          <ScopedFoldersTable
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
    </div>
  );
}
