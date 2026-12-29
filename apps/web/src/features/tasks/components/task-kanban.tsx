/* eslint-disable nodus-internal/max-lines-warn -- доска канбана задач: системные/маршрутные колонки, DnD и пустые состояния (#438, #1970) */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DndContext, DragOverlay } from '@dnd-kit/core';
import { type FilterGroup, type TaskListItem, type TaskListMode } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { useOpenCard } from '../../../app/shell/use-card-stack.js';
import { useAliveProcessTypes } from '../../../shared/api/process-types-api.js';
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
import { useQuickCreateStages } from '../../../shared/tasks/quick-create-stages.js';
import { useQuickCreate } from '../../../shared/tasks/quick-create.js';
import { BoardParentHighlightProvider } from '../../../shared/ui/board/board-parent-highlight.js';
import { BoardScroller } from '../../../shared/ui/board/board-scroller.js';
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
import { TaskKanbanColumn } from './task-kanban-column.js';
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
  viewKey = 'tasks.kanban',
  mode,
  role,
  typeId,
  filter,
  serverFilter,
  onCreate,
  onShowAllMine,
  hasActiveFilters = false,
  onResetFilters,
  search,
}: {
  /** Ключ поверхности видимости полей карточки (`tasks.kanban` или `tasks.kanban.type.<uuid>`, #1925). */
  viewKey?: string;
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
  /** Сужена ли выборка поиском, фильтром, ролью или типом (#1970). */
  hasActiveFilters?: boolean;
  /** Сброс поиска, фильтров, роли и типа (#1970). */
  onResetFilters?: () => void;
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
          hideEmptyClosed: mode === 'my_actions' || mode === 'my_unread' || mode === 'my_overdue',
        })
      : mergeKanbanColumns(rawStages, { hideEmpty: false });
  }, [stagesReady, rawStages, isAllTypes, mode]);
  const axis = useMemo(() => mergedColumnAxis(columns), [columns]);
  const columnById = useMemo(() => new Map(columns.map((c) => [c.id, c])), [columns]);

  const { data: processTypes } = useAliveProcessTypes();
  const quick = useQuickCreate();
  const liveTouchedAt = useCommentsTouchedAt();
  const cardFields = useTaskCardFields({
    projectAvailable: projectsAvailable(),
    typeId: filterTypeId,
  });
  const { isVisible, fields } = useViewFields(viewKey, cardFields);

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
    hasActiveOverlay: actions.hasActiveOverlay,
  });

  const allowedDropColumns = useKanbanDropTargets(board.activeTask, columns);
  allowedDropRef.current = allowedDropColumns;

  const signature = board.stageList.map((s) => `${s.id}:${s.count}`).join('|');
  const [prevSignature, setPrevSignature] = useState(signature);
  if (prevSignature !== signature) {
    setPrevSignature(signature);
    setCountDelta({});
  }

  // Бесшовная смена доски: пока грузятся новые стадии и первые страницы колонок, удерживаем последний снимок.
  const currentSynced = stagesReady && (columns.length === 0 || board.synced);
  const lastSnapshotRef = useRef<BoardSnapshot | null>(null);
  const liveSnap = useMemo<BoardSnapshot>(
    () => ({
      columns,
      axis,
      items: board.items,
      cursors: board.cursors,
      mode,
      isAllTypes,
      typeId: filterTypeId,
    }),
    [columns, axis, board.items, board.cursors, mode, isAllTypes, filterTypeId],
  );
  useEffect(() => {
    if (currentSynced) lastSnapshotRef.current = liveSnap;
  }, [currentSynced, liveSnap]);

  const display: BoardSnapshot | null = currentSynced ? liveSnap : lastSnapshotRef.current;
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
  const openCard = useOpenCard();
  const handleOpenParent = useCallback(
    (id: string, rect: DOMRect) => openCard({ kind: 'task', id }, rect),
    [openCard],
  );

  // Достижимые для быстрого `+` стадии выбранного типа (#1689, #1969).
  const quickCreateStages = useQuickCreateStages(processTypes, display?.typeId);

  if (!display) return <KanbanSkeleton className="pt-0" columns={4} />;

  const dndDisabled = display.isAllTypes || filtering || transitioning || actions.hasActiveOverlay;
  const hasAnyCard =
    display.columns.length > 0 &&
    display.columns.some((s) => s.count + (countDelta[s.id] ?? 0) > 0);
  const filteredEmpty =
    (hasActiveFilters || filtering) && currentSynced && visibleItems.length === 0;
  const empty = filteredEmpty || (!hasActiveFilters && !filtering && !hasAnyCard);

  return (
    <DndContext
      sensors={board.sensors}
      collisionDetection={board.collision}
      measuring={board.measuring}
      autoScroll={board.autoScroll}
      {...board.dndHandlers}
    >
      {empty ? (
        <div
          data-tasks-empty-overlay=""
          className="pointer-events-none absolute inset-x-0 top-1/4 z-10 flex justify-center px-6"
        >
          <TasksEmpty
            mode={display.mode}
            filtered={filteredEmpty}
            onCreate={onCreate}
            onShowAllMine={onShowAllMine}
            onResetFilters={onResetFilters}
            className="pointer-events-auto"
          />
        </div>
      ) : null}

      <BoardParentHighlightProvider items={visibleItems} onOpenTask={handleOpenParent}>
        <BoardScroller
          className={cn(
            'pt-0 transition-opacity duration-150',
            transitioning && hasAnyCard && 'pointer-events-none opacity-60',
          )}
        >
          {display.columns.map((stage) => {
            const rawCards = visibleItems.filter((t) => display.axis.keyOf(t) === stage.id);
            const cards = board.activeTask
              ? rawCards
              : [...rawCards].sort((a, b) => {
                  const ta = Math.max(Date.parse(a.updatedAt) || 0, liveTouchedAt[a.id] ?? 0);
                  const tb = Math.max(Date.parse(b.updatedAt) || 0, liveTouchedAt[b.id] ?? 0);
                  return tb - ta;
                });
            const totalCount = stage.count + (countDelta[stage.id] ?? 0);
            const singleStageId = stage.stageIds.length === 1 ? stage.stageIds[0] : undefined;
            const canQuickCreateColumn = Boolean(
              singleStageId && quickCreateStages?.has(singleStageId),
            );
            return (
              <TaskKanbanColumn
                key={stage.id}
                stage={stage}
                cards={cards}
                filtering={filtering}
                totalCount={totalCount}
                hasNext={display.cursors[stage.id] != null}
                loadingMore={Boolean(board.loadingMore[stage.id])}
                onLoadMore={board.loadMore}
                dropDisabled={Boolean(allowedDropColumns && !allowedDropColumns.has(stage.id))}
                dndDisabled={dndDisabled}
                isAllTypes={display.isAllTypes}
                canQuickCreate={canQuickCreateColumn}
                numberById={board.numberById}
                isVisible={isVisible}
                fields={fields}
                busyTaskId={actions.busyTaskId}
                onRunPrimaryAction={(t) => void actions.runPrimaryAction(t)}
                onRunSecondaryAction={(t, item) => void actions.runSecondaryAction(t, item)}
                onQuickCreate={(stageId, title) =>
                  quick.run({
                    title,
                    stageId,
                    ...(display.typeId ? { typeId: display.typeId } : {}),
                    onCreated: (task) => {
                      const colKey = display.axis.keyOf(task) ?? stage.id;
                      board.insertNewTask(colKey, task);
                      setCountDelta((prev) => ({ ...prev, [colKey]: (prev[colKey] ?? 0) + 1 }));
                    },
                  })
                }
              />
            );
          })}
        </BoardScroller>
      </BoardParentHighlightProvider>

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
