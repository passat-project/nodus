import { List, Plus, SquareKanban } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { TaskListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import { openTaskCreate } from '../../../shared/tasks/task-create-store.js';
import { useDebouncedValue } from '../../../shared/lib/use-debounced-value.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { CardTabToolbar } from '../../../shared/ui/entity-card/card-tab-toolbar.js';
import { MobileFab } from '../../../shared/ui/mobile-fab.js';
import { ListToolbar } from '../../../shared/views/list-toolbar.js';
import type { ActiveListFilter } from '../../../shared/views/list-filters.js';
import type { ListExtParams } from '../../../shared/views/list-ext/list-ext-query.js';
import { useFilterWorkspace } from '../../../shared/views/use-filter-workspace.js';
import { createViewStoreColumnsBridge } from '../../../shared/views/view-store-columns-bridge.js';
import {
  TASK_DEFAULT_VISIBLE_FIELDS,
  TASK_EXCLUDE_FROM_SERVER_TREE,
  taskBuiltinPresets,
  taskSearchText,
  useTaskFilterDefs,
} from '../../../shared/views/task-filter-fields.js';
import { ViewSettings } from '../../../shared/views/view-settings.js';
import { KanbanViewSettings } from '../../../shared/views/kanban-view-settings.js';
import { useTaskCardFields } from '../../../shared/views/task-card-fields.js';
import { useTaskTableFields } from '../../../shared/views/task-table-fields.js';
import { ProjectKanban } from './project-kanban.js';
import { ProjectTaskList } from './project-task-list.js';

type TasksView = 'list' | 'kanban';

const tasksViews: { id: TasksView; label: string; icon: typeof List }[] = [
  { id: 'list', label: ui.tasks.viewList, icon: List },
  { id: 'kanban', label: ui.tasks.viewKanban, icon: SquareKanban },
];

/**
 * Вкладка «Задачи» карточки проекта: строка инструментов (единый стандарт)
 * — переключатель вида Список/Канбан, локальный поиск по задачам проекта,
 * фильтр по атрибутам с пресетами, шестерёнка отображаемых полей активного
 * вида. Органы управления — в ЗОНЕ ЗАДАЧ, не в таб-баре карточки (вердикт
 * владельца 2026-09-11); поле «Проект» фильтра скрыто (контекст очевиден).
 */
export function ProjectTasksTab({ projectId }: { projectId: string }) {
  const isMobile = useIsMobile();
  const [view, setView] = useState<TasksView>('list');
  const viewKey = view === 'kanban' ? 'projects.kanban' : 'projects.tasks';
  const defs = useTaskFilterDefs({ projectVisible: false });
  const listFields = useTaskTableFields({ projectVisible: false });
  const columnsBridge = useMemo(
    () =>
      view === 'list'
        ? createViewStoreColumnsBridge('projects.tasks', 'task', listFields)
        : undefined,
    [listFields, view],
  );
  const toolbar = useFilterWorkspace({
    viewKey,
    entity: 'task',
    projectId,
    defs,
    builtinPresets: taskBuiltinPresets,
    defaultVisibleFields: TASK_DEFAULT_VISIBLE_FIELDS,
    excludeFromServerTree: TASK_EXCLUDE_FROM_SERVER_TREE,
    columnsBridge,
  });
  // Серверный поиск (#956): задачи проекта пагинированы — клиентский фильтр
  // видел только загруженную страницу.
  const search = useDebouncedValue(toolbar.query.trim(), 250);
  /** Выбранный в фильтре тип задач для контекстных атрибутов канбана (#1426). */
  const filterTypeId =
    typeof toolbar.filters.type === 'string' && toolbar.filters.type.length > 0
      ? toolbar.filters.type
      : undefined;
  const cardFields = useTaskCardFields({ projectVisible: false, typeId: filterTypeId });
  const clientDefs = useMemo(
    () => defs.filter((d) => TASK_EXCLUDE_FROM_SERVER_TREE.has(d.id)),
    [defs],
  );
  const filter = useMemo<ActiveListFilter<TaskListItem>>(
    // Основные и кастомные условия применяет сервер через `filterTree`/`viewId` (#1319).
    () => ({ defs: clientDefs, state: toolbar.filters, query: '', searchText: taskSearchText }),
    [clientDefs, toolbar.filters],
  );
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

  return (
    <div className="relative flex h-full flex-col">
      {/* БЕЗ border-b (канон раунда 6 + вердикт владельца 12.09.2026): линия
          под тулбаром читалась «полоской под поиском»; вкладки-списки
          карточек и журналы — одинаково без неё. */}
      <CardTabToolbar>
        <ListToolbar
          className={isMobile ? 'min-w-0 flex-1' : 'min-w-0 flex-1 px-0'}
          toolbar={toolbar}
          workspace={toolbar}
          defs={defs}
          builtinPresets={taskBuiltinPresets}
          mobileSecondary={null}
          left={
            <div className="flex items-center gap-2">
              {/* Закон кнопки создания (вердикт 15.09.2026): первичное действие
                  вкладки-списка — первый элемент строки инструментов, проект
                  подставлен в окно создания задачи. */}
              <Button type="button" onClick={() => openTaskCreate({ projectId })}>
                <Plus data-icon="inline-start" />
                {ui.common.create}
              </Button>
              <div className="flex items-center rounded-lg border border-border p-0.5">
                {tasksViews.map((v) => (
                  <button
                    key={v.id}
                    type="button"
                    onClick={() => setView(v.id)}
                    aria-pressed={view === v.id}
                    title={v.label}
                    aria-label={v.label}
                    className={cn(
                      'flex size-6 items-center justify-center rounded-md transition-colors',
                      view === v.id
                        ? 'bg-accent text-foreground'
                        : 'text-muted-foreground hover:text-foreground/80',
                    )}
                  >
                    <v.icon className="size-3.5" strokeWidth={1.75} />
                  </button>
                ))}
              </div>
            </div>
          }
          right={
            !isMobile ? (
              view === 'kanban' ? (
                <KanbanViewSettings viewKey="projects.kanban" defs={cardFields} />
              ) : (
                <ViewSettings viewKey="projects.tasks" defs={listFields} supportsWrap={false} />
              )
            ) : undefined
          }
        />
      </CardTabToolbar>
      <div className="min-h-0 flex-1">
        {isMobile || view === 'list' ? (
          <ProjectTaskList
            projectId={projectId}
            filter={filter}
            search={search}
            extParams={extParams}
          />
        ) : (
          <ProjectKanban
            projectId={projectId}
            filter={filter}
            serverFilter={toolbar.serverFilter}
            search={search}
          />
        )}
      </div>
      {isMobile ? (
        <MobileFab label={ui.tasks.createTask} onClick={() => openTaskCreate({ projectId })} />
      ) : null}
    </div>
  );
}
