import { useMemo, useState } from 'react';
import { DndContext, DragOverlay } from '@dnd-kit/core';
import { ui, type TaskListItem, type TaskListMode } from '@nodus/contracts';

import { useTaskStages } from '../../../shared/api/task-stages.js';
import {
  groupColumnsByState,
  mergeKanbanColumns,
  mergedColumnAxis,
} from '../../../shared/lib/board/merged-columns.js';
import { useQuickCreate } from '../../../shared/tasks/quick-create.js';
import { BoardColumn } from '../../../shared/ui/board/board-column.js';
import { BoardScroller } from '../../../shared/ui/board/board-scroller.js';
import { BoardSortableCard } from '../../../shared/ui/board/board-sortable-card.js';
import { KanbanSkeleton } from '../../../shared/ui/board/kanban-skeleton.js';
import { useKanbanBoard } from '../../../shared/ui/board/use-kanban-board.js';
import { isFilteringActive, type ActiveListFilter } from '../../../shared/views/list-filters.js';
import { useTaskCardFields } from '../../../shared/views/task-card-fields.js';
import { useFilteredList } from '../../../shared/views/use-list-toolbar.js';
import { useViewFields } from '../../../shared/views/use-view-fields.js';
import {
  KANBAN_RECENT_CLOSED_DAYS,
  tasksBoardFeedUrl,
  tasksBoardKey,
} from '../api/tasks-board-prefetch.js';
import { bumpCountDelta } from '../lib/kanban-count.js';
import { TaskKanbanCard } from './task-kanban-card.js';
import type { MyTaskRole } from './task-mode-switch.js';
import { TasksEmpty } from './tasks-empty.js';
import { useKanbanActions } from './use-kanban-actions.js';

/**
 * Канбан раздела «Задачи» по реальным статусам маршрутов (#438, ADR-0026):
 * - заменяет снятый «Мой план»;
 * - одинаковые названия статусов разных типов внутри одного этапа объединяются
 *   в одну колонку; над группами колонок идут тонкие подписи этапов;
 * - на сквозных режимах пустые колонки скрываются; при фильтре по одному типу
 *   виден весь маршрут этого типа целиком;
 * - на карточке встроена главная кнопка-действие (без окна срабатывает в 1 клик,
 *   с окном открывает окно перехода прямо на доске);
 * - перенос (DnD) исполняет реальный переход маршрута с открытием окна при
 *   необходимости и откатом при отмене/ошибке.
 */
export function TaskKanban({
  mode,
  role,
  filter,
  onCreate,
  onShowAllMine,
  search,
}: {
  mode: TaskListMode;
  role?: MyTaskRole;
  filter?: ActiveListFilter<TaskListItem>;
  onCreate?: () => void;
  onShowAllMine?: () => void;
  /** Серверный поиск (#956): уже debounced; сужает фиды колонок на сервере. */
  search?: string;
}) {
  const filterTypeId =
    typeof filter?.state.type === 'string' && filter.state.type.length > 0
      ? filter.state.type
      : undefined;
  const effectiveRole =
    mode === 'all_mine' ? role : filter?.state.role === 'decider' ? 'decider' : undefined;

  const { data: rawStages, isLoading: stagesLoading } = useTaskStages({
    mode,
    role: effectiveRole,
    typeId: filterTypeId,
    recentClosedDays: KANBAN_RECENT_CLOSED_DAYS,
  });

  const columns = useMemo(
    () => mergeKanbanColumns(rawStages ?? [], { hideEmpty: !filterTypeId }),
    [rawStages, filterTypeId],
  );
  const stageGroups = useMemo(() => groupColumnsByState(columns), [columns]);
  const axis = useMemo(() => mergedColumnAxis(columns), [columns]);
  const columnById = useMemo(() => new Map(columns.map((c) => [c.id, c])), [columns]);

  const quick = useQuickCreate();
  const cardFields = useTaskCardFields();
  const { isVisible, fields } = useViewFields('tasks.kanban', cardFields);

  const [countDelta, setCountDelta] = useState<Record<string, number>>({});
  const bump = (fromId: string, toId: string, d: 1 | -1) =>
    setCountDelta((prev) => bumpCountDelta(prev, fromId, toId, d));

  const query = search?.trim() ?? '';
  const actions = useKanbanActions(columns);

  const board = useKanbanBoard({
    axis,
    stages: rawStages ? columns : undefined,
    queryKey: tasksBoardKey({
      mode,
      role: effectiveRole,
      typeId: filterTypeId,
      search: query,
    }),
    feedUrl: (columnId, cursor, limit) => {
      const col = columnById.get(columnId);
      const stageIds = col?.stageIds ?? [columnId];
      return tasksBoardFeedUrl({
        stageIds,
        mode,
        role: effectiveRole,
        typeId: filterTypeId,
        cursor,
        limit,
        search: query,
        recentClosedDays: col?.systemState === 'closed' ? KANBAN_RECENT_CLOSED_DAYS : undefined,
        includePrimaryAction: true,
      });
    },
    onMove: (vars, opts) => {
      const task = board.items.find((item) => item.id === vars.taskId);
      actions.handleBoardMove(task, vars, opts);
    },
    onMoveCommitted: (fromId, toId) => bump(fromId, toId, 1),
    onMoveRolledBack: (fromId, toId) => bump(fromId, toId, -1),
  });

  const signature = board.stageList.map((s) => `${s.id}:${s.count}`).join('|');
  const [prevSignature, setPrevSignature] = useState(signature);
  if (prevSignature !== signature) {
    setPrevSignature(signature);
    setCountDelta({});
  }

  // Клиентская фильтрация: поля, которые уже применил сервер (role=decider, type),
  // не режут набор повторно; при активных фильтрах/поиске drag выключен.
  const visibleItems = useFilteredList(board.items, filter);
  const filtering = isFilteringActive(filter) || query !== '';

  if (stagesLoading || (!board.ready && columns.length > 0)) {
    return <KanbanSkeleton className="pt-0" columns={Math.max(columns.length, 4)} />;
  }

  const empty =
    !filtering &&
    (columns.length === 0 || board.stageList.every((s) => s.count + (countDelta[s.id] ?? 0) === 0));

  return (
    <DndContext
      sensors={board.sensors}
      collisionDetection={board.collision}
      measuring={board.measuring}
      autoScroll={board.autoScroll}
      {...board.dndHandlers}
    >
      {empty ? (
        <div className="pointer-events-none absolute inset-x-0 top-1/4 z-10 flex justify-center px-6">
          <TasksEmpty
            mode={mode}
            onCreate={onCreate}
            onShowAllMine={onShowAllMine}
            className="pointer-events-auto"
          />
        </div>
      ) : null}

      <BoardScroller className="pt-0">
        {stageGroups.map((group) => (
          <div key={group.state} className="flex h-full shrink-0 flex-col">
            {/* Тонкая подпись этапа над группой колонок (#438, ADR-0026). */}
            <div className="mb-1.5 flex items-center gap-2 px-1">
              <span className="text-[11px] font-semibold tracking-wider text-muted-foreground/80 uppercase leading-none pt-px">
                {group.label}
              </span>
              {group.state === 'closed' ? (
                <span className="text-[11px] text-muted-foreground/60 leading-none pt-px">
                  · {ui.tasks.recentClosedHint}
                </span>
              ) : null}
              <span className="h-px flex-1 bg-border/50" />
            </div>

            <div className="flex min-h-0 flex-1 gap-3">
              {group.columns.map((stage) => {
                const cards = visibleItems.filter((t) => axis.keyOf(t) === stage.id);
                const totalCount = stage.count + (countDelta[stage.id] ?? 0);
                const singleStageId = stage.stageIds.length === 1 ? stage.stageIds[0] : undefined;
                return (
                  <BoardColumn
                    key={stage.id}
                    stage={stage}
                    count={filtering ? cards.length : totalCount}
                    total={filtering ? totalCount : undefined}
                    cardIds={cards.map((t) => t.id)}
                    hasNext={
                      board.cursors[stage.id] !== null && board.cursors[stage.id] !== undefined
                    }
                    loadingMore={Boolean(board.loadingMore[stage.id])}
                    onLoadMore={board.loadMore}
                    emptyLabel={ui.tasks.emptyColumn}
                    dropLabel={ui.tasks.dropHere}
                    quickAdd={
                      singleStageId && stage.systemState !== 'closed'
                        ? {
                            placeholder: ui.tasks.quickTaskPlaceholder,
                            addButtonLabel: ui.tasks.create,
                            onCreate: (_colId, title) =>
                              quick.run({
                                title,
                                stageId: singleStageId,
                                ...(filterTypeId ? { typeId: filterTypeId } : {}),
                                onCreated: (task) => {
                                  const colKey = axis.keyOf(task) ?? stage.id;
                                  board.insertNewTask(colKey, task);
                                  setCountDelta((prev) => ({
                                    ...prev,
                                    [colKey]: (prev[colKey] ?? 0) + 1,
                                  }));
                                },
                              }),
                          }
                        : undefined
                    }
                  >
                    {cards.map((task) => (
                      <BoardSortableCard key={task.id} id={task.id} disabled={filtering}>
                        {({ placeholder }) => (
                          <TaskKanbanCard
                            task={task}
                            parentNumber={
                              task.parentId ? board.numberById.get(task.parentId) : undefined
                            }
                            isVisible={isVisible}
                            fields={fields}
                            placeholder={placeholder}
                            onRunPrimaryAction={(t) => void actions.runPrimaryAction(t)}
                            primaryActionPending={actions.busyTaskId === task.id}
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

      <DragOverlay>
        {board.activeTask ? (
          <TaskKanbanCard
            task={board.activeTask}
            parentNumber={board.activeParent}
            isVisible={isVisible}
            fields={fields}
            overlay
          />
        ) : null}
      </DragOverlay>
      {actions.dialogs}
    </DndContext>
  );
}
