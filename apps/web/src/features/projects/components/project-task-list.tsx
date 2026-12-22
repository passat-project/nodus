import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ui, type TaskListItem } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Empty, EmptyContent, EmptyHeader, EmptyTitle } from '@nodus/ui/components/empty';
import { Skeleton } from '@nodus/ui/components/skeleton';

import { useOpenCard } from '../../../app/shell/use-card-stack.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { MobileTaskListView } from '../../../shared/tasks/mobile-task-list-view.js';
import { graphWidth, TaskListTree } from '../../../shared/tasks/task-list-graph.js';
import { TaskListRow, type TaskTreeFieldDef } from '../../../shared/tasks/task-list-row.js';
import { buildTaskRows, filterVisibleRows, type TaskRow } from '../../../shared/tasks/task-tree.js';
import { EdgeHints } from '../../../shared/ui/board/board-scroller.js';
import { useBoardEdgeScroll } from '../../../shared/ui/board/use-board-edge-scroll.js';
import { uiPx } from '../../../shared/ui/ui-scale.js';
import { makeCardRowMenuItems } from '../../../shared/views/card-row-menu.js';
import { DataTableHeader } from '../../../shared/views/data-table-header.js';
import type { ActiveListFilter } from '../../../shared/views/list-filters.js';
import type { ListExtParams } from '../../../shared/views/list-ext/list-ext-query.js';
import { LEADING_COL_W, type RowMenuItem } from '../../../shared/views/row-menu.js';
import { sortRows } from '../../../shared/views/sort-rows.js';
import { useTaskTableFields } from '../../../shared/views/task-table-fields.js';
import { useInfiniteSentinel } from '../../../shared/views/use-infinite-sentinel.js';
import { useFilteredList } from '../../../shared/views/use-list-toolbar.js';
import { useTableColumnLayout } from '../../../shared/views/use-table-column-layout.js';
import { useViewFields } from '../../../shared/views/use-view-fields.js';
import { useProjectTaskPages } from '../api/projects-api.js';

/** Ключ пресета колонок и сортировки вкладки «Задачи → Список» карточки проекта. */
const PROJECT_TASKS_VIEW_KEY = 'projects.tasks';
/** Предел автодогрузки страниц по 100 задач (до 1 000 задач целиком), чтобы
 *  ветки подзадач не рвались на границе страницы при сортировке `number DESC`,
 *  но гигантские проекты не грузили тысячи записей без прокрутки (#1739). */
export const MAX_AUTO_LOAD_PAGES = 10;

const EMPTY_ITEMS: TaskListItem[] = [];
const NOOP = () => undefined;

/**
 * Вид «Список» вкладки «Задачи» карточки проекта: отображает задачи и
 * подзадачи деревом на тех же общих примитивах, что и журнал «Задачи»
 * (`buildTaskRows`, `TaskListRow`, `TaskListTree`), сохраняя память колонок
 * `projects.tasks`, ресайз, перестановку, фильтры, серверный поиск и мобильный
 * вид (#1739). Автодогружает до `MAX_AUTO_LOAD_PAGES` страниц в фоне без
 * скрытия уже загруженных строк; при сбое загрузки показывает явный повтор.
 */
export function ProjectTaskList({
  projectId,
  filter,
  search,
  extParams,
}: {
  projectId: string;
  filter?: ActiveListFilter<TaskListItem>;
  /** Серверный поиск (#956): уже debounced строкой инструментов. */
  search?: string;
  /** Серверное дерево условий `filterTree`/`viewId` (#1319). */
  extParams?: ListExtParams;
}) {
  const isMobile = useIsMobile();
  const containerRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const openCard = useOpenCard();
  const {
    data,
    isLoading,
    isError,
    isPlaceholderData,
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage,
    refetch,
  } = useProjectTaskPages(projectId, search, extParams);

  const pageCount = data?.pages.length ?? 0;
  // Не запускаем автодогрузку по placeholderData другого фильтра/проекта;
  // при ошибке или достижении лимита останавливаем цикл (остальное — sentinel/повтор).
  const canAutoLoad =
    !isPlaceholderData && Boolean(hasNextPage) && !isError && pageCount < MAX_AUTO_LOAD_PAGES;

  useEffect(() => {
    if (canAutoLoad && !isFetchingNextPage) void fetchNextPage();
  }, [canAutoLoad, isFetchingNextPage, fetchNextPage]);

  const rawItems = useMemo(() => data?.pages.flatMap((p) => p.items) ?? EMPTY_ITEMS, [data]);
  // При переключении на другой проект `keepPreviousData` временно отдаёт задачи
  // старого проекта — не показываем чужие строки до прихода первого ответа.
  const isDifferentProjectPlaceholder =
    isPlaceholderData && rawItems.some((item) => item.project?.id && item.project.id !== projectId);
  // Скелетон — только на холодной загрузке или переключении проекта. Фоновая
  // догрузка стр. 2..10 не размонтирует таблицу (не теряет scrollTop/RowMenu/ResizeObserver).
  const isSkeleton =
    isLoading || isDifferentProjectPlaceholder || (rawItems.length === 0 && isFetchingNextPage);
  const isPartialError = isError && hasNextPage && rawItems.length > 0;
  const isBackgroundLoading = !isSkeleton && canAutoLoad;

  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  /** Каскадное раскрытие графа: null — без анимации (сворачивание). */
  const [reveal, setReveal] = useState<{ taskId: string | null; key: number } | null>(() => ({
    taskId: null,
    key: 1,
  }));
  const collapsedRef = useRef(collapsed);
  collapsedRef.current = collapsed;

  const baseFields = useTaskTableFields({ projectVisible: false });
  // Добавляем счётчик свёрнутых потомков `+N` в ячейку названия, не меняя
  // общий контракт `useTaskTableFields` для плоских таблиц других модулей.
  const treeFields = useMemo<TaskTreeFieldDef[]>(
    () =>
      baseFields.map((field) =>
        field.id === 'title'
          ? {
              ...field,
              render: (task, ctx) => (
                <>
                  {field.render(task)}
                  {ctx.branchCollapsed && (ctx.childCount ?? 0) > 0 ? (
                    <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
                      +{ctx.childCount}
                    </span>
                  ) : null}
                </>
              ),
            }
          : field,
      ),
    [baseFields],
  );
  const { visibleFields, sort, setWidth, cycleSort, commitOrder, widthSet } = useViewFields(
    PROJECT_TASKS_VIEW_KEY,
    treeFields,
  );

  const filtered = useFilteredList(rawItems, filter);
  const hasServerSort = (extParams?.sort?.length ?? 0) > 0;
  // Клиентская сортировка применяется до сборки дерева: сортируются сиблинги
  // внутри веток без разрыва иерархии. При серверной сортировке держим порядок API.
  const sorted = useMemo(
    () => (hasServerSort ? filtered : sortRows(filtered, sort, baseFields, (t) => t.id)),
    [filtered, hasServerSort, sort, baseFields],
  );
  const rows = useMemo(() => buildTaskRows(sorted), [sorted]);
  const visible = useMemo(() => filterVisibleRows(rows, collapsed), [rows, collapsed]);

  useInfiniteSentinel(containerRef, sentinelRef, {
    hasNextPage: !canAutoLoad && !isError && hasNextPage,
    isFetchingNextPage,
    onLoadMore: () => void fetchNextPage(),
  });

  const maxDepth = useMemo(
    () => visible.reduce((max, row) => Math.max(max, row.depth), 0),
    [visible],
  );
  const treeWidth = useMemo(() => graphWidth(maxDepth), [maxDepth]);
  const { layoutFields, onResizeStart, onResize, onResizeEnd, onAutoFit } = useTableColumnLayout({
    containerRef,
    fields: visibleFields,
    widthSet,
    setWidth,
    fixedTracksPx: LEADING_COL_W + treeWidth,
    fixedTracksCount: 2,
    hasRows: !isSkeleton && visible.length > 0,
    viewKey: PROJECT_TASKS_VIEW_KEY,
  });

  const gridTemplateColumns = useMemo(
    () =>
      `${LEADING_COL_W}px ${treeWidth}px ${layoutFields.map((f) => `${f.width ?? uiPx(120)}px`).join(' ')}`,
    [layoutFields, treeWidth],
  );

  const toggleBranch = useCallback((taskId: string) => {
    const isCollapsed = collapsedRef.current.has(taskId);
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(taskId)) next.delete(taskId);
      else next.add(taskId);
      return next;
    });
    if (isCollapsed) {
      setReveal((prev) => ({ taskId, key: (prev?.key ?? 0) + 1 }));
    } else {
      setReveal(null);
    }
  }, []);

  const openTask = useCallback(
    (row: TaskRow, rowEl: HTMLElement) => {
      openCard({ kind: 'task', id: row.task.id }, rowEl.getBoundingClientRect());
    },
    [openCard],
  );

  const taskRowMenu = useCallback(
    (row: TaskRow): RowMenuItem[] =>
      makeCardRowMenuItems({ kind: 'task', id: row.task.id }, (ref) => openCard(ref)),
    [openCard],
  );

  const [hovered, setHovered] = useState(false);
  const edge = useBoardEdgeScroll(containerRef, {
    pan: false,
    mounted: !isSkeleton && visible.length > 0,
  });

  const handleRetryNextPage = useCallback(() => {
    void fetchNextPage();
  }, [fetchNextPage]);

  const handleRetryInitial = useCallback(() => {
    void refetch();
  }, [refetch]);

  if (isMobile) {
    return (
      <div className="flex h-full flex-col">
        <div className="min-h-0 flex-1">
          <MobileTaskListView
            tasks={visible.map((row) => row.task)}
            isLoading={isSkeleton}
            isFetchingNextPage={isFetchingNextPage || isBackgroundLoading}
            isError={isError && rawItems.length === 0}
            onRetry={handleRetryInitial}
            showProject={false}
            onOpenTask={(taskId) => openCard({ kind: 'task', id: taskId })}
            containerRef={containerRef}
            sentinelRef={sentinelRef}
          />
        </div>
        {isPartialError ? (
          <div
            role="alert"
            className="flex items-center justify-center gap-2 border-t border-border/60 bg-card px-4 py-2 text-xs text-muted-foreground"
          >
            <span>{ui.common.loadError}</span>
            <Button type="button" variant="ghost" size="sm" onClick={handleRetryNextPage}>
              {ui.common.retry}
            </Button>
          </div>
        ) : null}
      </div>
    );
  }

  if (isSkeleton) {
    return (
      <div className="flex flex-col gap-2 p-4">
        {[0, 1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-12 w-full" />
        ))}
      </div>
    );
  }

  return (
    <div
      className="relative h-full"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
    >
      <div
        ref={containerRef}
        role="table"
        aria-label={ui.tasks.title}
        className="h-full overflow-auto"
        {...edge.handlers}
      >
        <DataTableHeader
          fields={layoutFields}
          sort={hasServerSort ? undefined : sort}
          headerChecked={false}
          hasActions={false}
          showSelection={false}
          style={{ gridTemplateColumns }}
          afterLeading={<span />}
          onToggleAll={NOOP}
          onResizeStart={onResizeStart}
          onResize={onResize}
          onResizeEnd={onResizeEnd}
          onAutoFit={onAutoFit}
          onCycleSort={cycleSort}
          isSortable={hasServerSort ? () => false : undefined}
          onReorder={commitOrder}
        />
        {visible.length === 0 ? (
          <div className="flex justify-center px-6 pt-16">
            <Empty className="border-0">
              <EmptyHeader>
                <EmptyTitle>{isError ? ui.common.loadError : ui.filters.notFound}</EmptyTitle>
              </EmptyHeader>
              {isError ? (
                <EmptyContent>
                  <Button type="button" variant="ghost" onClick={handleRetryInitial}>
                    {ui.common.retry}
                  </Button>
                </EmptyContent>
              ) : null}
            </Empty>
          </div>
        ) : (
          <div className="relative">
            {visible.map((row) => (
              <TaskListRow
                key={row.task.id}
                row={row}
                isSelected={false}
                selectable={false}
                branchCollapsed={collapsed.has(row.task.id)}
                fields={layoutFields}
                gridTemplateColumns={gridTemplateColumns}
                onOpen={openTask}
                onToggleBranch={toggleBranch}
                rowMenu={taskRowMenu}
              />
            ))}
            <TaskListTree rows={visible} width={treeWidth} reveal={reveal} />
          </div>
        )}
        {isPartialError ? (
          <div
            role="alert"
            className="flex items-center justify-center gap-2 py-3 text-xs text-muted-foreground"
          >
            <span>{ui.common.loadError}</span>
            <Button type="button" variant="ghost" size="sm" onClick={handleRetryNextPage}>
              {ui.common.retry}
            </Button>
          </div>
        ) : isBackgroundLoading ? (
          <div className="flex items-center justify-center gap-2 py-3 text-xs text-muted-foreground">
            <span>{ui.common.loading}</span>
            <Skeleton className="h-6 w-32" />
          </div>
        ) : !canAutoLoad && !isError && hasNextPage ? (
          <div ref={sentinelRef} className="flex justify-center py-3">
            <Skeleton className="h-8 w-48" />
          </div>
        ) : null}
      </div>
      <EdgeHints room={edge.room} hot={edge.hot} show={hovered} />
    </div>
  );
}
