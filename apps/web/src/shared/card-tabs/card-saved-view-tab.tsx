import { BookMarked } from 'lucide-react';
import { ui, type SavedView } from '@nodus/contracts';
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@nodus/ui/components/empty';
import { Spinner } from '@nodus/ui/components/spinner';

import { CardTabToolbar } from '../ui/entity-card/card-tab-toolbar.js';
import { FilterPanelExtSections } from '../views/filter-panel-ext.js';
import { useSavedView } from '../views/list-ext/saved-views-api.js';
import type { FilterFieldDef } from '../views/list-filters.js';
import { ListToolbar } from '../views/list-toolbar.js';
import { taskBuiltinPresets } from '../views/task-filter-fields.js';
import { ViewSettings } from '../views/view-settings.js';
import {
  ScopedFoldersTable,
  ScopedLettersTable,
  ScopedTasksTable,
} from './card-saved-view-tables.js';
import { useCardSavedViewContent } from './use-card-saved-view-content.js';

/** Пропсы вкладки сохранённого списка в принудительной рамке места (#637). */
export interface CardSavedViewTabProps {
  viewId: string;
  scope: 'folder' | 'project';
  projectId?: string | null;
  nodeId?: string | null;
}

/** Множество сущностей, поддерживаемых в сохранённых списках карточки. */
const ALLOWED_SAVED_VIEW_ENTITIES = new Set(['task', 'letter', 'folder']);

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
  if (isError || !view || !ALLOWED_SAVED_VIEW_ENTITIES.has(view.entity)) {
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
  const {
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
  } = useCardSavedViewContent({ view, scope, projectId, nodeId });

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
                filledFields={filledFields}
              />
            ),
            ...(projectId && scope === 'project' && exportCsv
              ? {
                  onExportCsv: () =>
                    void exportCsv({
                      entity,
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
            taskFilter={taskFilter}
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
