import { useEffect, useMemo, useRef, useState } from 'react';
import { DndContext, DragOverlay } from '@dnd-kit/core';
import { ui, type FilterGroup, type TaskListItem, type TaskListMode } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { projectsAvailable } from '../../../shared/api/projects-available.js';
import { useTaskStages } from '../../../shared/api/task-stages.js';
import type { BoardAxis } from '../../../shared/lib/board/kanban-board.js';
import {
  buildSystemStateColumns,
  mergeKanbanColumns,
  mergedColumnAxis,
  type MergedKanbanColumn,
} from '../../../shared/lib/board/merged-columns.js';
import { useCommentsTouchedAt } from '../../../shared/tasks/comments-live.js';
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
import { tasksBoardFeedUrl, tasksBoardKey } from '../api/tasks-board-prefetch.js';
import { bumpCountDelta } from '../lib/kanban-count.js';
import { useKanbanDropTargets } from '../lib/use-kanban-drop-targets.js';
import { TaskKanbanCard } from './task-kanban-card.js';
import type { MyTaskRole } from './task-mode-switch.js';
import { TasksEmpty } from './tasks-empty.js';
import { useKanbanActions } from './use-kanban-actions.js';

/** Снимок последней готовой доски: удерживается на экране с мягким
 *  затуханием, пока прогружается новый режим/тип, чтобы смена шла в один кадр. */
interface BoardSnapshot {
  columns: MergedKanbanColumn[];
  axis: BoardAxis;
  items: TaskListItem[];
  cursors: Record<string, string | null>;
  mode: TaskListMode;
  isAllTypes: boolean;
  typeId?: string;
}

/**
 * Канбан раздела «Задачи» (#438, ADR-0026):
 * - в режиме «Все типы» показывает системные колонки (Ожидание / В работе /
 *   Пауза / На утверждении / Итог) без DnD, а на карточке — компактный бейдж
 *   реального статуса процесса;
 * - при выборе конкретного типа через «Все типы ▾» показывает точные статусы
 *   именно этого маршрута, включает полноценный DnD и быстрое создание `+`;
 * - все колонки лежат напрямую в `BoardScroller` → всегда равной ширины;
 * - при смене режима или типа старая доска мягко приглушается до полной
 *   загрузки новой и обновляется одним плавным кадром без скелетона и рывков.
 */
export function TaskKanban({
  mode,
  role,
  typeId,
  filter,
  serverFilter,
  onCreate,
  onShowAllMine,
  search,
}: {
  mode: TaskListMode;
  role?: MyTaskRole;
  /** Выбранный тип задачи (undefined = «Все типы»). */
  typeId?: string;
  filter?: ActiveListFilter<TaskListItem>;
  /** Серверное дерево условий и срез завершённых из `useFilterWorkspace` (#1319). */
  serverFilter?: {
    filterTree: FilterGroup | null;
    viewId?: string;
    closedSliceDays: number | null;
  };
  onCreate?: () => void;
  onShowAllMine?: () => void;
  /** Серверный поиск (#956): уже debounced; сужает фиды колонок на сервере. */
  search?: string;
}) {
  const filterTypeId =
    typeId ??
    (typeof filter?.state.type === 'string' && filter.state.type.length > 0
      ? filter.state.type
      : undefined);
  const isAllTypes = !filterTypeId;
  const effectiveRole =
    filter?.state.role === 'decider' ? 'decider' : mode === 'all_mine' ? role : undefined;

  const { data: rawStages, isPlaceholderData: stagesPlaceholder } = useTaskStages({
    mode,
    role: effectiveRole,
    typeId: filterTypeId,
    filterTree: serverFilter?.filterTree,
    viewId: serverFilter?.viewId,
    recentClosedDays: serverFilter?.closedSliceDays ?? undefined,
  });
  const stagesReady = Boolean(rawStages && !stagesPlaceholder);

  const columns = useMemo(() => {
    if (!stagesReady || !rawStages) return [];
    return isAllTypes
      ? buildSystemStateColumns(rawStages, {
          hideEmptyClosed: mode === 'my_actions' || mode === 'my_overdue',
        })
      : mergeKanbanColumns(rawStages, { hideEmpty: false });
  }, [stagesReady, rawStages, isAllTypes, mode]);
  const axis = useMemo(() => mergedColumnAxis(columns), [columns]);
  const columnById = useMemo(() => new Map(columns.map((c) => [c.id, c])), [columns]);

  const quick = useQuickCreate();
  const liveTouchedAt = useCommentsTouchedAt();
  const cardFields = useTaskCardFields({
    projectAvailable: projectsAvailable(),
    typeId: filterTypeId,
  });
  const { isVisible, fields } = useViewFields('tasks.kanban', cardFields);

  const [countDelta, setCountDelta] = useState<Record<string, number>>({});
  const bump = (fromId: string, toId: string, d: 1 | -1) =>
    setCountDelta((prev) => bumpCountDelta(prev, fromId, toId, d));

  const query = search?.trim() ?? '';
  const actions = useKanbanActions(columns);
  const allowedDropRef = useRef<ReadonlySet<string> | null>(null);

  const serverFilterKey = useMemo(() => {
    if (!serverFilter) return '';
    return JSON.stringify([
      serverFilter.filterTree,
      serverFilter.viewId ?? '',
      serverFilter.closedSliceDays ?? '',
    ]);
  }, [serverFilter]);

  const board = useKanbanBoard({
    axis,
    // Не стартуем фиды под новым queryKey, пока едут стадии нового режима/типа.
    stages: stagesReady ? columns : undefined,
    queryKey: tasksBoardKey({
      mode,
      role: effectiveRole,
      typeId: filterTypeId,
      search: query,
      filterKey: serverFilterKey || undefined,
    }),
    feedUrl: (columnId, cursor, limit) => {
      const col = columnById.get(columnId);
      const stageIds = col?.stageIds ?? [];
      if (stageIds.length === 0) return null;
      return tasksBoardFeedUrl({
        stageIds,
        mode,
        role: effectiveRole,
        typeId: filterTypeId,
        cursor,
        limit,
        search: query,
        filterTree: serverFilter?.filterTree,
        viewId: serverFilter?.viewId,
        recentClosedDays: serverFilter?.closedSliceDays ?? undefined,
        includePrimaryAction: true,
      });
    },
    onMove: (vars, opts) => {
      const task = board.items.find((item) => item.id === vars.taskId);
      actions.handleBoardMove(task, vars, opts);
    },
    onMoveCommitted: (fromId, toId) => bump(fromId, toId, 1),
    onMoveRolledBack: (fromId, toId) => bump(fromId, toId, -1),
    canDropToStage: (stageId) => !allowedDropRef.current || allowedDropRef.current.has(stageId),
  });

  const allowedDropColumns = useKanbanDropTargets(board.activeTask, columns);
  allowedDropRef.current = allowedDropColumns;

  const signature = board.stageList.map((s) => `${s.id}:${s.count}`).join('|');
  const [prevSignature, setPrevSignature] = useState(signature);
  if (prevSignature !== signature) {
    setPrevSignature(signature);
    setCountDelta({});
  }

  // Бесшовная смена доски: пока грузятся новые стадии и первые страницы всех
  // колонок, удерживаем последний готовый снимок с мягким opacity-60.
  const currentSynced = stagesReady && (columns.length === 0 || board.synced);
  const lastSnapshotRef = useRef<BoardSnapshot | null>(null);
  useEffect(() => {
    if (!currentSynced) return;
    lastSnapshotRef.current = {
      columns,
      axis,
      items: board.items,
      cursors: board.cursors,
      mode,
      isAllTypes,
      typeId: filterTypeId,
    };
  }, [currentSynced, columns, axis, board.items, board.cursors, mode, isAllTypes, filterTypeId]);

  const display: BoardSnapshot | null = currentSynced
    ? {
        columns,
        axis,
        items: board.items,
        cursors: board.cursors,
        mode,
        isAllTypes,
        typeId: filterTypeId,
      }
    : lastSnapshotRef.current;
  const transitioning = !currentSynced && display !== null;

  // Серверные срезы (`type`, `scope`) не считаются клиентской фильтрацией,
  // чтобы выбор типа включал DnD и показывал чистые счётчики колонок.
  const clientFilter = useMemo<ActiveListFilter<TaskListItem> | undefined>(() => {
    if (!filter) return undefined;
    return {
      ...filter,
      defs: filter.defs.filter((d) => d.id !== 'type' && d.id !== 'scope'),
    };
  }, [filter]);
  const visibleItems = useFilteredList(display?.items ?? [], clientFilter);
  const filtering = isFilteringActive(clientFilter) || query !== '';

  if (!display) {
    return <KanbanSkeleton className="pt-0" columns={4} />;
  }

  const dndDisabled = display.isAllTypes || filtering || transitioning;
  const hasAnyCard =
    display.columns.length > 0 &&
    display.columns.some((s) => s.count + (countDelta[s.id] ?? 0) > 0);
  // Не скрываем пустой стейт во время `transitioning`, чтобы плашка не мерцала при каждом клике в фильтре (#1319).
  const empty = !filtering && !hasAnyCard;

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
            mode={display.mode}
            onCreate={onCreate}
            onShowAllMine={onShowAllMine}
            className="pointer-events-auto"
          />
        </div>
      ) : null}

      <BoardScroller
        className={cn(
          'pt-0 transition-opacity duration-150',
          transitioning && hasAnyCard && 'pointer-events-none opacity-60',
        )}
      >
        {display.columns.map((stage) => {
          const rawCards = visibleItems.filter((t) => display.axis.keyOf(t) === stage.id);
          // Внутри каждой колонки задачи идут по последней активности (свежие
          // изменения и новые сообщения — сверху). Во время DnD порядок не
          // пересортировывается, чтобы не мешать перетаскиванию.
          const cards = board.activeTask
            ? rawCards
            : [...rawCards].sort((a, b) => {
                const ta = Math.max(Date.parse(a.updatedAt) || 0, liveTouchedAt[a.id] ?? 0);
                const tb = Math.max(Date.parse(b.updatedAt) || 0, liveTouchedAt[b.id] ?? 0);
                return tb - ta;
              });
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
                display.cursors[stage.id] !== null && display.cursors[stage.id] !== undefined
              }
              loadingMore={Boolean(board.loadingMore[stage.id])}
              onLoadMore={board.loadMore}
              emptyLabel={ui.tasks.emptyColumn}
              dropLabel={ui.tasks.dropHere}
              dropDisabled={Boolean(allowedDropColumns && !allowedDropColumns.has(stage.id))}
              quickAdd={
                !display.isAllTypes && singleStageId && stage.systemState !== 'closed'
                  ? {
                      placeholder: ui.tasks.quickTaskPlaceholder,
                      addButtonLabel: ui.tasks.create,
                      onCreate: (_colId, title) =>
                        quick.run({
                          title,
                          stageId: singleStageId,
                          ...(display.typeId ? { typeId: display.typeId } : {}),
                          onCreated: (task) => {
                            const colKey = display.axis.keyOf(task) ?? stage.id;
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
                <BoardSortableCard key={task.id} id={task.id} disabled={dndDisabled}>
                  {({ placeholder }) => (
                    <TaskKanbanCard
                      task={task}
                      parentNumber={task.parentId ? board.numberById.get(task.parentId) : undefined}
                      isVisible={isVisible}
                      fields={fields}
                      placeholder={placeholder}
                      showStageBadge={display.isAllTypes}
                      onRunPrimaryAction={(t) => void actions.runPrimaryAction(t)}
                      onRunSecondaryAction={(t, item) => void actions.runSecondaryAction(t, item)}
                      primaryActionPending={actions.busyTaskId === task.id}
                    />
                  )}
                </BoardSortableCard>
              ))}
            </BoardColumn>
          );
        })}
      </BoardScroller>

      <DragOverlay>
        {board.activeTask ? (
          <TaskKanbanCard
            task={board.activeTask}
            parentNumber={board.activeParent}
            isVisible={isVisible}
            fields={fields}
            showStageBadge={display.isAllTypes}
            overlay
          />
        ) : null}
      </DragOverlay>
      {actions.dialogs}
    </DndContext>
  );
}
