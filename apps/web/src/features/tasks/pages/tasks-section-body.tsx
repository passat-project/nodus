import { createPortal } from 'react-dom';
import {
  ui,
  type FilterGroup,
  type TaskListItem,
  type TaskListMode,
  type ViewSort,
} from '@nodus/contracts';

import type { ActiveListFilter, FilterFieldDef } from '../../../shared/views/list-filters.js';
import {
  sortableListFieldOfColumn,
  type ListExtParams,
} from '../../../shared/views/list-ext/list-ext-query.js';
import type { ListExtState } from '../../../shared/views/list-ext/use-list-ext.js';
import { openTaskCreate } from '../../../shared/tasks/task-create-store.js';
import { MobileFab } from '../../../shared/ui/mobile-fab.js';
import { TaskKanban } from '../components/task-kanban.js';
import { TaskList } from '../components/task-list.js';
import type { MyTaskRole } from '../components/task-mode-switch.js';
import { TasksExtTable } from '../components/tasks-ext-table.js';

/** Рабочая область раздела «Задачи»: переключает список-дерево, ext-таблицу и канбан (+ мобильный FAB). */
export function TasksSectionBody({
  viewKey,
  effectiveView,
  useExtTable,
  isMobile,
  isActiveTab,
  mobileOverlayHost,
  effectiveMode,
  role,
  filterTypeId,
  search,
  filter,
  defs,
  extParams,
  ext,
  serverSort,
  serverFilter,
  hasActiveFilters,
  onResetFilters,
  onShowAllMine,
}: {
  viewKey: string;
  effectiveView: 'list' | 'kanban';
  useExtTable: boolean;
  isMobile: boolean;
  isActiveTab: boolean;
  mobileOverlayHost?: HTMLElement | null;
  effectiveMode: TaskListMode;
  role?: MyTaskRole;
  filterTypeId?: string;
  search: string;
  filter: ActiveListFilter<TaskListItem>;
  defs: readonly FilterFieldDef<TaskListItem>[];
  extParams: ListExtParams;
  ext: ListExtState;
  serverSort: ViewSort | null;
  serverFilter: {
    filterTree: FilterGroup | null;
    viewId?: string;
    closedSliceDays: number | null;
  };
  hasActiveFilters: boolean;
  onResetFilters: () => void;
  onShowAllMine: () => void;
}) {
  const handleCreate = () => openTaskCreate(filterTypeId ? { typeId: filterTypeId } : {});
  const fab =
    isMobile && isActiveTab ? (
      <MobileFab
        label={ui.tasks.createTask}
        onClick={handleCreate}
        className="pointer-events-auto"
      />
    ) : null;

  return (
    <>
      <div className="relative min-h-0 flex-1">
        {effectiveView === 'list' ? (
          useExtTable ? (
            <TasksExtTable
              viewKey={viewKey}
              mode={effectiveMode}
              role={role}
              typeId={filterTypeId}
              search={search}
              extParams={extParams}
              ext={ext}
              filter={filter}
              lookupDefs={defs}
              hasActiveFilters={hasActiveFilters}
              onResetFilters={onResetFilters}
            />
          ) : (
            <TaskList
              viewKey={viewKey}
              filter={filter}
              mode={effectiveMode}
              role={role}
              typeId={filterTypeId}
              search={search}
              hasActiveFilters={hasActiveFilters}
              onResetFilters={onResetFilters}
              onCreate={handleCreate}
              onShowAllMine={onShowAllMine}
              extParams={extParams}
              serverSort={serverSort}
              onServerSortCycle={(fieldId) =>
                ext.cycleColumnSort(fieldId, (id) => sortableListFieldOfColumn(id, 'task'))
              }
              isServerSortable={(fieldId) => sortableListFieldOfColumn(fieldId, 'task') !== null}
            />
          )
        ) : (
          <TaskKanban
            viewKey={viewKey}
            mode={effectiveMode}
            role={role}
            typeId={filterTypeId}
            filter={filter}
            serverFilter={serverFilter}
            search={search}
            hasActiveFilters={hasActiveFilters}
            onResetFilters={onResetFilters}
            onCreate={handleCreate}
            onShowAllMine={onShowAllMine}
          />
        )}
      </div>
      {fab ? (mobileOverlayHost ? createPortal(fab, mobileOverlayHost) : fab) : null}
    </>
  );
}
