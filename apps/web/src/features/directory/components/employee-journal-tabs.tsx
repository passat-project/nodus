import { useMemo, useRef } from 'react';
import { Plus } from 'lucide-react';
import type {
  FilterGroup,
  ProjectArchivedFilter,
  ProjectListItem,
  TaskListItem,
} from '@nodus/contracts';
import { effectiveFilterTree, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { useOpenCard } from '../../../app/shell/use-card-stack.js';
import { projectsAvailable } from '../../../shared/api/projects-available.js';
import { useAssigneeTasks, useMemberProjects } from '../../../shared/api/user-relations.js';
import { useDebouncedValue } from '../../../shared/lib/use-debounced-value.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { MobileTaskListView } from '../../../shared/tasks/mobile-task-list-view.js';
import { CardTabToolbar } from '../../../shared/ui/entity-card/card-tab-toolbar.js';
import { DataTable } from '../../../shared/views/data-table.js';
import { ListToolbar } from '../../../shared/views/list-toolbar.js';
import type { ActiveListFilter } from '../../../shared/views/list-filters.js';
import type { ListExtParams } from '../../../shared/views/list-ext/list-ext-query.js';
import { CLOSED_SLICE_FIELD_ID } from '../../../shared/views/filter-tree-codec.js';
import { useFilterWorkspace } from '../../../shared/views/use-filter-workspace.js';
import { useFilteredList } from '../../../shared/views/use-list-toolbar.js';
import {
  PROJECT_DEFAULT_VISIBLE_FIELDS,
  PROJECT_EXCLUDE_FROM_SERVER_TREE,
  projectBuiltinPresets,
  projectSearchText,
  useProjectFilterDefs,
} from '../../../shared/views/project-filter-fields.js';
import { useProjectTableFields } from '../../../shared/views/project-table-fields.js';
import {
  TASK_EXCLUDE_FROM_SERVER_TREE,
  taskBuiltinPresets,
  taskSearchText,
  useTaskFilterDefs,
} from '../../../shared/views/task-filter-fields.js';
import { useTaskTableFields } from '../../../shared/views/task-table-fields.js';
import { ViewSettings } from '../../../shared/views/view-settings.js';
import { MobileEmployeeProjectsList } from './mobile-employee-projects-list.js';

/**
 * Вкладки «Задачи»/«Проекты» карточки сотрудника — ПОЛНОЦЕННЫЕ журналы по
 * единому стандарту («модули не отличаются»): строка инструментов (поиск +
 * фильтр с пресетами + шестерёнка полей) над канонической таблицей.
 * Поиск серверный (#956): список сотрудника может быть длиннее одной страницы,
 * поэтому строка ищет по всей выдаче, а не по загруженным 100 строкам.
 * Фильтр «Ответственный» скрыт — список и так по сотруднику.
 */
export function EmployeeTasksTab({
  userId,
  onCreateTask,
}: {
  userId: string;
  /** «Создать» — экспресс-форма с исполнителем=сотрудник (вердикт 15.09.2026). */
  onCreateTask: () => void;
}) {
  const isMobile = useIsMobile();
  const containerRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const openCard = useOpenCard();
  const defs = useTaskFilterDefs({
    projectVisible: projectsAvailable(),
    assigneeVisible: false,
  });
  const toolbar = useFilterWorkspace({
    viewKey: 'directory.tasks',
    entity: 'task',
    defs,
    builtinPresets: taskBuiltinPresets,
    defaultVisibleFields: ['stage', 'creator', 'deadline', CLOSED_SLICE_FIELD_ID],
    excludeFromServerTree: TASK_EXCLUDE_FROM_SERVER_TREE,
  });
  const search = useDebouncedValue(toolbar.query.trim(), 250);
  const extParams = useMemo<ListExtParams>(
    () => ({
      filter: [],
      sort: [],
      totals: [],
      filterTree: toolbar.serverFilter.filterTree,
      viewId: toolbar.serverFilter.viewId,
      recentClosedDays: toolbar.serverFilter.closedSliceDays ?? undefined,
    }),
    [toolbar.serverFilter],
  );
  const { data, isLoading, isError, refetch } = useAssigneeTasks(userId, search, extParams);
  const tasks = data?.items ?? [];
  // Реестр колонок — хук: атрибуты портала (#632) приходят с сервера.
  const fields = useTaskTableFields();
  const clientDefs = useMemo(
    () => defs.filter((d) => TASK_EXCLUDE_FROM_SERVER_TREE.has(d.id)),
    [defs],
  );
  const filter = useMemo<ActiveListFilter<TaskListItem>>(
    // Основные и кастомные условия применяет сервер через `filterTree`/`viewId` (#1319).
    () => ({ defs: clientDefs, state: toolbar.filters, query: '', searchText: taskSearchText }),
    [clientDefs, toolbar.filters],
  );
  const rows = useFilteredList(tasks, filter);

  return (
    <div className="flex h-full flex-col">
      {/* БЕЗ border-b (канон раунда 6 + вердикт владельца 12.09.2026): линия
          под тулбаром читалась «полоской под поиском» — сегмент справа от
          поля, сжимающегося после закрытия панели фильтра. Журналы и
          вкладки-списки карточек выглядят ОДИНАКОВО. Воздух под полосой
          вкладок — `CardTabToolbar` (h-14, px-6), как в карточке проекта
          (#736/#750): тулбар внутри — без собственных полей. */}
      <CardTabToolbar>
        <ListToolbar
          className="min-w-0 flex-1 px-0"
          toolbar={toolbar}
          workspace={toolbar}
          defs={defs}
          builtinPresets={taskBuiltinPresets}
          left={
            // Закон кнопки создания (вердикт 15.09.2026): слева от поиска,
            // label «Создать», h-8 — и во вкладках карточек тоже.
            <Button onClick={onCreateTask}>
              <Plus data-icon="inline-start" />
              {ui.common.create}
            </Button>
          }
          right={!isMobile ? <ViewSettings viewKey="directory.tasks" defs={fields} /> : undefined}
        />
      </CardTabToolbar>
      <div className="min-h-0 flex-1">
        {isMobile ? (
          <MobileTaskListView
            tasks={rows}
            isLoading={isLoading}
            isFetchingNextPage={false}
            isError={isError}
            onRetry={() => void refetch()}
            onOpenTask={(taskId) => openCard({ kind: 'task', id: taskId })}
            containerRef={containerRef}
            sentinelRef={sentinelRef}
            empty={
              <p className="text-center text-sm text-muted-foreground">{ui.employees.noTasks}</p>
            }
          />
        ) : (
          <DataTable
            viewKey="directory.tasks"
            /* Массовых действий нет — выбор строк не предлагаем (#962). */
            selectable={false}
            defs={fields}
            rows={rows}
            rowKey={(task) => task.id}
            isLoading={isLoading}
            isError={isError}
            onRetry={() => void refetch()}
            emptyTitle={ui.employees.noTasks}
            onOpenRow={(task, rowEl) =>
              openCard({ kind: 'task', id: task.id }, rowEl.getBoundingClientRect())
            }
          />
        )}
      </div>
    </div>
  );
}

/** Проверяет, содержит ли дерево фильтрации правило по полю `archived` (#1319). */
function hasArchivedRule(tree: FilterGroup | null | undefined): boolean {
  if (!tree) return false;
  return tree.items.some((item) =>
    item.kind === 'rule' ? item.field === 'archived' : hasArchivedRule(item),
  );
}

export function EmployeeProjectsTab({ userId }: { userId: string }) {
  const isMobile = useIsMobile();
  const openCard = useOpenCard();
  const defs = useProjectFilterDefs();
  const toolbar = useFilterWorkspace({
    viewKey: 'directory.projects',
    entity: 'project',
    defs,
    builtinPresets: projectBuiltinPresets,
    defaultVisibleFields: PROJECT_DEFAULT_VISIBLE_FIELDS,
    excludeFromServerTree: PROJECT_EXCLUDE_FROM_SERVER_TREE,
  });
  const search = useDebouncedValue(toolbar.query.trim(), 250);
  const extParams = useMemo<ListExtParams>(
    () => ({
      filter: [],
      sort: [],
      totals: [],
      filterTree: toolbar.serverFilter.filterTree,
      viewId: toolbar.serverFilter.viewId,
    }),
    [toolbar.serverFilter],
  );
  const rawArchived = toolbar.filters.archived;
  const explicitArchived: ProjectArchivedFilter | undefined =
    rawArchived === 'exclude' || rawArchived === 'only' || rawArchived === 'all'
      ? rawArchived
      : undefined;
  const activeSavedView = toolbar.serverFilter.viewId
    ? toolbar.views.find((v) => v.id === toolbar.serverFilter.viewId)
    : undefined;
  const archived: ProjectArchivedFilter | undefined =
    explicitArchived ??
    (hasArchivedRule(toolbar.serverFilter.fullTree) ||
    (activeSavedView && hasArchivedRule(effectiveFilterTree(activeSavedView)))
      ? 'all'
      : undefined);
  const { data, isLoading, isError, refetch } = useMemberProjects(userId, {
    enabled: projectsAvailable(),
    search,
    ext: extParams,
    ...(archived ? { archived } : {}),
  });
  const projects = data?.items ?? [];
  // Реестр колонок — хук: атрибуты портала (#632) приходят с сервера.
  const fields = useProjectTableFields();
  const clientDefs = useMemo(
    () => defs.filter((d) => PROJECT_EXCLUDE_FROM_SERVER_TREE.has(d.id)),
    [defs],
  );
  const filter = useMemo<ActiveListFilter<ProjectListItem>>(
    // Основные и кастомные условия применяет сервер через `filterTree`/`viewId` (#1319).
    () => ({ defs: clientDefs, state: toolbar.filters, query: '', searchText: projectSearchText }),
    [clientDefs, toolbar.filters],
  );
  const rows = useFilteredList(projects, filter);

  return (
    <div className="flex h-full flex-col">
      {/* БЕЗ border-b — канон единой строки инструментов (см. задачи выше);
          воздух под полосой вкладок — `CardTabToolbar`. */}
      <CardTabToolbar>
        <ListToolbar
          className="min-w-0 flex-1 px-0"
          toolbar={toolbar}
          workspace={toolbar}
          defs={defs}
          builtinPresets={projectBuiltinPresets}
          right={
            !isMobile ? <ViewSettings viewKey="directory.projects" defs={fields} /> : undefined
          }
        />
      </CardTabToolbar>
      <div className="min-h-0 flex-1">
        {isMobile ? (
          <MobileEmployeeProjectsList
            projects={rows}
            isLoading={isLoading}
            isError={isError}
            onRetry={() => void refetch()}
            onOpenProject={(projectId) => openCard({ kind: 'project', id: projectId })}
          />
        ) : (
          <DataTable
            viewKey="directory.projects"
            /* Массовых действий нет — выбор строк не предлагаем (#962). */
            selectable={false}
            defs={fields}
            rows={rows}
            rowKey={(project) => project.id}
            isLoading={isLoading}
            isError={isError}
            onRetry={() => void refetch()}
            emptyTitle={ui.employees.noProjects}
            onOpenRow={(project, rowEl) =>
              openCard({ kind: 'project', id: project.id }, rowEl.getBoundingClientRect())
            }
          />
        )}
      </div>
    </div>
  );
}
