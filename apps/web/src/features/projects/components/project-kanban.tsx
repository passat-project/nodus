import { useCallback, useMemo } from 'react';
import { DndContext, DragOverlay } from '@dnd-kit/core';
import type { FilterGroup, TaskListItem } from '@nodus/contracts';
import { TASK_TITLE_MAX_LENGTH, ui } from '@nodus/contracts';

import { useOpenCard } from '../../../app/shell/use-card-stack.js';
import { useAliveProcessTypes } from '../../../shared/api/process-types-api.js';
import { tasksKeys } from '../../../shared/api/tasks-keys.js';
import { useTaskStages } from '../../../shared/api/task-stages.js';
import {
  groupColumnsByState,
  mergeKanbanColumns,
  mergedColumnAxis,
} from '../../../shared/lib/board/merged-columns.js';
import { useQuickCreateStagesForTypes } from '../../../shared/tasks/quick-create-stages.js';
import { useQuickCreate } from '../../../shared/tasks/quick-create.js';
import { BoardColumn } from '../../../shared/ui/board/board-column.js';
import { BoardParentHighlightProvider } from '../../../shared/ui/board/board-parent-highlight.js';
import { BoardScroller } from '../../../shared/ui/board/board-scroller.js';
import { BoardSortableCard } from '../../../shared/ui/board/board-sortable-card.js';
import { BoardTaskCard } from '../../../shared/ui/board/board-task-card.js';
import { KanbanSkeleton } from '../../../shared/ui/board/kanban-skeleton.js';
import { useKanbanBoard } from '../../../shared/ui/board/use-kanban-board.js';
import { isFilteringActive, type ActiveListFilter } from '../../../shared/views/list-filters.js';
import { useTaskCardFields } from '../../../shared/views/task-card-fields.js';
import { useFilteredList } from '../../../shared/views/use-list-toolbar.js';
import { useViewFields } from '../../../shared/views/use-view-fields.js';
import { useMoveProjectTask } from '../api/projects-api.js';

/**
 * Проектный канбан (#438, #1319): задачи всех типов проекта на объединённых колонках
 * реальных статусов маршрутов, сгруппированных по этапам (Ожидание → В работе →
 * Пауза → Утверждение → Итог). Срез завершённых задач управляется видимым
 * серверным фильтром (без скрытого хардкода 14 дней).
 */
export function ProjectKanban({
  projectId,
  filter,
  serverFilter,
  search,
}: {
  projectId: string;
  filter?: ActiveListFilter<TaskListItem>;
  /** Серверное дерево условий и срез завершённых из `useFilterWorkspace` (#1319). */
  serverFilter?: {
    filterTree: FilterGroup | null;
    viewId?: string;
    closedSliceDays: number | null;
  };
  /** Серверный поиск (#956): уже debounced; сужает фиды колонок на сервере. */
  search?: string;
}) {
  const filterTypeId =
    typeof filter?.state.type === 'string' && filter.state.type.length > 0
      ? filter.state.type
      : undefined;
  const { data: rawStages } = useTaskStages({
    scope: 'all',
    projectId,
    typeId: filterTypeId,
    filterTree: serverFilter?.filterTree,
    viewId: serverFilter?.viewId,
    recentClosedDays: serverFilter?.closedSliceDays ?? undefined,
  });
  const columns = useMemo(
    () => mergeKanbanColumns(rawStages ?? [], { hideEmpty: !filterTypeId }),
    [rawStages, filterTypeId],
  );
  const stageGroups = useMemo(() => groupColumnsByState(columns), [columns]);
  const axis = useMemo(() => mergedColumnAxis(columns), [columns]);
  const columnById = useMemo(() => new Map(columns.map((c) => [c.id, c])), [columns]);

  const move = useMoveProjectTask();
  const quick = useQuickCreate();
  const { data: processTypes } = useAliveProcessTypes();
  // Определяем достижимые при быстром `+` стадии видимых типов проекта (#1969).
  const boardTypeIds = useMemo(() => {
    if (filterTypeId) return [filterTypeId];
    const ids = new Set<string>();
    for (const stage of rawStages ?? []) {
      if (stage.typeId) ids.add(stage.typeId);
    }
    return [...ids];
  }, [filterTypeId, rawStages]);
  const quickCreateStages = useQuickCreateStagesForTypes(processTypes, boardTypeIds);
  const cardFields = useTaskCardFields({ projectVisible: false, typeId: filterTypeId });
  const { isVisible, fields } = useViewFields('projects.kanban', cardFields);
  const openCard = useOpenCard();

  const query = search?.trim() ?? '';
  const filterKey = useMemo(
    () =>
      serverFilter
        ? JSON.stringify([
            serverFilter.filterTree,
            serverFilter.viewId ?? '',
            serverFilter.closedSliceDays ?? '',
          ])
        : '',
    [serverFilter],
  );
  const board = useKanbanBoard({
    axis,
    stages: rawStages ? columns : undefined,
    queryKey: tasksKeys.kanban(
      `project:${projectId}${filterKey ? `|flt:${filterKey}` : ''}`,
      query || undefined,
    ),
    feedUrl: (columnId, cursor, limit) => {
      const col = columnById.get(columnId);
      const stageIds = col?.stageIds ?? [columnId];
      const qs = new URLSearchParams();
      if (stageIds.length === 1) qs.set('stageId', stageIds[0]!);
      else qs.set('stageIds', stageIds.join(','));
      qs.set('projectId', projectId);
      qs.set('scope', 'all');
      qs.set('limit', String(limit));
      if (query) qs.set('search', query);
      if (cursor) qs.set('cursor', cursor);
      if (serverFilter?.filterTree) qs.set('filterTree', JSON.stringify(serverFilter.filterTree));
      if (serverFilter?.viewId) qs.set('viewId', serverFilter.viewId);
      if (serverFilter?.closedSliceDays) {
        qs.set('recentClosedDays', String(serverFilter.closedSliceDays));
      }
      return `/tasks?${qs.toString()}`;
    },
    onMove: (vars, opts) => {
      const col = columnById.get(vars.stageId);
      const task = board.items.find((item) => item.id === vars.taskId);
      const targetStageId =
        (task && col?.stagesByType[task.type.id]?.[0]?.id) ?? col?.stageIds[0] ?? vars.stageId;
      move.mutate(
        { taskId: vars.taskId, stageId: targetStageId, index: vars.index },
        { onError: opts.onError, onSettled: opts.onSettled },
      );
    },
  });

  const visibleItems = useFilteredList(board.items, filter);
  const filtering = isFilteringActive(filter) || query !== '';
  const handleOpenParent = useCallback(
    (id: string, rect: DOMRect) => openCard({ kind: 'task', id }, rect),
    [openCard],
  );

  if (!board.ready && columns.length > 0) {
    return <KanbanSkeleton />;
  }

  return (
    <DndContext
      sensors={board.sensors}
      collisionDetection={board.collision}
      measuring={board.measuring}
      autoScroll={board.autoScroll}
      {...board.dndHandlers}
    >
      <BoardParentHighlightProvider items={visibleItems} onOpenTask={handleOpenParent}>
        <BoardScroller className="pt-3">
          {stageGroups.map((group) => (
            <div key={group.state} className="flex h-full shrink-0 flex-col">
              <div className="mb-1.5 flex items-center gap-2 px-1">
                <span className="text-[11px] font-semibold tracking-wider text-muted-foreground/80 uppercase leading-none pt-px">
                  {group.label}
                </span>
                <span className="h-px flex-1 bg-border/50" />
              </div>
              <div className="flex min-h-0 flex-1 gap-3">
                {group.columns.map((stage) => {
                  const totalCards = board.items.filter((t) => axis.keyOf(t) === stage.id).length;
                  const cards = visibleItems.filter((t) => axis.keyOf(t) === stage.id);
                  const singleStageId = stage.stageIds.length === 1 ? stage.stageIds[0] : undefined;
                  return (
                    <BoardColumn
                      key={stage.id}
                      stage={stage}
                      count={cards.length}
                      total={filtering && query === '' ? totalCards : undefined}
                      cardIds={cards.map((t) => t.id)}
                      hasNext={
                        board.cursors[stage.id] !== null && board.cursors[stage.id] !== undefined
                      }
                      loadingMore={Boolean(board.loadingMore[stage.id])}
                      onLoadMore={board.loadMore}
                      emptyLabel={ui.tasks.emptyColumn}
                      dropLabel={ui.tasks.dropHere}
                      quickAdd={
                        singleStageId &&
                        stage.systemState !== 'closed' &&
                        quickCreateStages.has(singleStageId)
                          ? {
                              placeholder: ui.tasks.quickTaskPlaceholder,
                              addButtonLabel: ui.tasks.create,
                              maxLength: TASK_TITLE_MAX_LENGTH,
                              onCreate: (_colId, title) =>
                                quick.run({
                                  title,
                                  stageId: singleStageId,
                                  projectId,
                                  ...(filterTypeId ? { typeId: filterTypeId } : {}),
                                  onCreated: (task) =>
                                    board.insertNewTask(axis.keyOf(task) ?? stage.id, task),
                                }),
                            }
                          : undefined
                      }
                    >
                      {cards.map((task) => (
                        <BoardSortableCard key={task.id} id={task.id} disabled={filtering}>
                          {({ placeholder }) => (
                            <BoardTaskCard
                              task={task}
                              parentNumber={
                                task.parentId ? board.numberById.get(task.parentId) : undefined
                              }
                              isVisible={isVisible}
                              fields={fields}
                              placeholder={placeholder}
                              onOpen={(t, rect) => openCard({ kind: 'task', id: t.id }, rect)}
                            />
                          )}
                        </BoardSortableCard>
                      ))}
                    </BoardColumn>
                  );
                })}
              </div>
            </div>
          ))}
        </BoardScroller>
      </BoardParentHighlightProvider>
      <DragOverlay>
        {board.activeTask ? (
          <BoardTaskCard
            task={board.activeTask}
            parentNumber={board.activeParent}
            isVisible={isVisible}
            fields={fields}
            overlay
            onOpen={() => {}}
          />
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}
