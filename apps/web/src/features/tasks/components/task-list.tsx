/* eslint-disable nodus-internal/max-lines-warn -- дерево-журнал задач: иерархия, ресайз, массовые действия, пустое состояние и ошибки (#311, #1970) */
import { useCallback, useMemo, useRef, useState } from 'react';
import { Permission, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Empty, EmptyContent, EmptyTitle } from '@nodus/ui/components/empty';
import { Skeleton } from '@nodus/ui/components/skeleton';

import { useOpenCard } from '../../../app/shell/use-card-stack.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { DataTableHeader } from '../../../shared/views/data-table-header.js';
import { LEADING_COL_W, type RowMenuItem } from '../../../shared/views/row-menu.js';
import type { ListExtParams } from '../../../shared/views/list-ext/list-ext-query.js';
import { sortRows } from '../../../shared/views/sort-rows.js';
import { useInfiniteSentinel } from '../../../shared/views/use-infinite-sentinel.js';
import { useRowSelection } from '../../../shared/views/use-row-selection.js';
import { useTableColumnLayout } from '../../../shared/views/use-table-column-layout.js';
import { useTableScrollAndSticky } from '../../../shared/views/table-sticky.js';
import type { ActiveListFilter } from '../../../shared/views/list-filters.js';
import { useFilteredList } from '../../../shared/views/use-list-toolbar.js';
import { useViewFields } from '../../../shared/views/use-view-fields.js';
import { uiPx } from '../../../shared/ui/ui-scale.js';
import { EdgeHints } from '../../../shared/ui/board/board-scroller.js';
import { useTasksPages, usePrefetchTask } from '../api/tasks-api.js';
import type { TaskListItem, TaskListMode, ViewSort } from '@nodus/contracts';
import { useTaskListFields } from '../lib/task-fields.js';
import { buildTaskRows, filterVisibleRows, type TaskRow } from '../../../shared/tasks/task-tree.js';
import { graphWidth } from '../../../shared/tasks/task-list-graph.js';
import {
  buildTaskRowMenu,
  TaskListRow,
  TaskTreeRowsHost,
} from '../../../shared/tasks/task-list-row.js';
import { TaskBulkIsland } from './task-bulk-island.js';
import { TaskDeleteDialog } from './task-delete-dialog.js';
import { MobileTaskCardList } from './mobile-task-card-list.js';
import { TasksEmpty } from './tasks-empty.js';

/**
 * Список задач (вид «Список»): иерархия со сворачиванием веток, как папки в
 * проводнике. Граф вложенности — единый SVG-оверлей (непрерывные рёбра без
 * зазоров, каскадное построение при раскрытии, ширина колонки растёт с
 * глубиной). Таблица — модель Битрикса: все колонки фиксированной ширины
 * (без fr-компенсации — ручка ресайза следует за курсором 1:1, соседние
 * колонки не «уезжают»), ширина таблицы — по содержимому, при переполнении —
 * горизонтальный скролл. Настройки — шестерёнка в шапке страницы, ширина —
 * ручкой на грани хедера, с памятью между сессиями.
 */
export function TaskList({
  viewKey = 'tasks.list',
  filter,
  onCreate,
  onShowAllMine,
  hasActiveFilters,
  onResetFilters,
  scope = 'mine',
  mode,
  role,
  typeId,
  search,
  extParams,
  serverSort,
  onServerSortCycle,
  isServerSortable,
}: {
  /** Ключ поверхности хранения колонок/ширин (`tasks.list` или `tasks.list.type.<uuid>`, #1925). */
  viewKey?: string;
  filter?: ActiveListFilter<TaskListItem>;
  onCreate?: () => void;
  onShowAllMine?: () => void;
  /** Сужена ли выборка поиском/фильтром/ролью/типом (#1970). */
  hasActiveFilters?: boolean;
  /** Сброс поиска, фильтров, роли и типа (#1970). */
  onResetFilters?: () => void;
  scope?: 'mine' | 'all';
  /** Режим экрана «Задачи» (#438): имеет приоритет над `scope`. */
  mode?: TaskListMode;
  role?: 'assignee' | 'creator' | 'coexecutor' | 'observer';
  /** Серверный фильтр по типу задачи (кнопка «Все типы ▾», #438). */
  typeId?: string;
  /** Серверный поиск (#956): приходит уже debounced из строки инструментов. */
  search?: string;
  /** Расширение #435: предикаты фильтра уходят на сервер (атрибуты). */
  extParams?: ListExtParams;
  /** Серверная сортировка активна: хедер кликает в onServerSortCycle. */
  serverSort?: ViewSort | null;
  onServerSortCycle?: (fieldId: string) => void;
  isServerSortable?: (fieldId: string) => boolean;
}) {
  // Пресет «Ждут моего решения» (#433) — серверный срез: role=decider,
  // scope принудительно all. Режим «Все мои» с уточнением роли передаёт role на сервер.
  const deciderOnly = filter?.state.role === 'decider';
  const effectiveRole = deciderOnly ? 'decider' : mode === 'all_mine' ? role : undefined;
  const { data, isLoading, isError, refetch, hasNextPage, isFetchingNextPage, fetchNextPage } =
    useTasksPages(mode ?? scope, effectiveRole, search, extParams, typeId);
  const openCard = useOpenCard();
  const isMobile = useIsMobile();
  const prefetch = usePrefetchTask();
  // Удаление из журнала (канон меню строки, 25.10.2026): пункт виден тому, кому
  // сервер разрешит удаление — постановщику или держателю task.manage_any.
  const meId = useAuthStore((s) => s.user?.id);
  const permissions = useAuthStore((s) => s.user?.permissions);
  const canManageAny = (permissions ?? []).includes(Permission.TASK_MANAGE_ANY);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  /** Каскадное построение графа: id раскрытой задачи (null — стартовая
   *  загрузка, каскад по всему списку; null у самого reveal — сворачивание,
   *  без анимации); key перезапускает draw-on только нового раскрытия. */
  const [reveal, setReveal] = useState<{ taskId: string | null; key: number } | null>(() => ({
    taskId: null,
    key: 1,
  }));
  const taskListFields = useTaskListFields(typeId);
  const view = useViewFields(viewKey, taskListFields);
  const containerRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);

  const items = useMemo(() => data?.pages.flatMap((p) => p.items) ?? [], [data]);
  // Локальный фильтр строки инструментов применяет только АТРИБУТЫ: запрос
  // поиска ушёл на сервер (#956) — иначе он видел бы лишь загруженные
  // страницы и «врал» на пагинации. Дерево строится из видимого; родитель
  // вне фильтра отображается корнем — ограничение клиентской фильтрации дерева.
  const filtered = useFilteredList(items, filter);
  // Сортировка (концепт #4): ПЛОСКИЙ список до построения дерева — получается
  // сортировка СИБЛИНГОВ внутри веток, структура дерева не ломается. #435:
  // активная серверная сортировка держит порядок страниц — клиент не
  // пересортировывает (дерево строится из серверного порядка сиблингов).
  const sorted = useMemo(
    () => (serverSort ? filtered : sortRows(filtered, view.sort, taskListFields, (t) => t.id)),
    [filtered, view.sort, taskListFields, serverSort],
  );
  const rows = useMemo(() => buildTaskRows(sorted), [sorted]);
  const visible = useMemo(() => filterVisibleRows(rows, collapsed), [rows, collapsed]);
  // Множественный выбор строк (модель Битрикс24, вердикт 15.09.2026):
  // та же механика, что в DataTable (useRowSelection + ведущая колонка).
  const visibleKeys = useMemo(() => visible.map((row) => row.task.id), [visible]);
  const { selected, toggle, toggleAll, clear, headerChecked } = useRowSelection(visibleKeys);
  const selectedIds = useMemo(() => [...selected], [selected]);

  // Бесконечная подгрузка страниц: sentinel у дна скролл-контейнера таблицы
  // (shared-хук, модель битриксовского журнала).
  useInfiniteSentinel(containerRef, sentinelRef, {
    hasNextPage,
    isFetchingNextPage,
    onLoadMore: fetchNextPage ? () => void fetchNextPage() : undefined,
  });

  const maxDepth = useMemo(
    () => visible.reduce((max, row) => Math.max(max, row.depth), 0),
    [visible],
  );
  // Единая раскладка, ручной ресайз (в т.ч. Shift+drag) и Excel-автоподбор (#937, #1490, #1836).
  const { layoutFields, onResizeStart, onResize, onResizeEnd, onAutoFit } = useTableColumnLayout({
    containerRef,
    fields: view.visibleFields,
    widthSet: view.widthSet,
    setWidth: view.setWidth,
    setWidths: view.setWidths,
    fixedTracksPx: LEADING_COL_W + graphWidth(maxDepth),
    fixedTracksCount: 2,
    hasRows: !isLoading && !isMobile && visible.length > 0,
    viewKey,
  });

  const gridTemplateColumns = useMemo(
    () =>
      `${LEADING_COL_W}px ${graphWidth(maxDepth)}px ${layoutFields.map((f) => `${f.width ?? uiPx(120)}px`).join(' ')}`,
    [layoutFields, maxDepth],
  );

  const collapsedRef = useRef(collapsed);
  collapsedRef.current = collapsed;

  /** Раскрытие/сворачивание ветки (стабильная ссылка без зависимости от collapsed, #1431 —
   *  не пробивает React.memo(TaskListRow) и не вызывает побочный setState внутри updater). */
  const toggleBranch = useCallback((taskId: string) => {
    const isCollapsed = collapsedRef.current.has(taskId);
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(taskId)) next.delete(taskId);
      else next.add(taskId);
      return next;
    });
    // Диапазон анимации граф вычисляет по id: перерисовывается только ствол
    // этой ветки и её новые дети (#1018).
    if (isCollapsed) {
      setReveal((r) => ({ taskId, key: (r?.key ?? 0) + 1 }));
    } else {
      setReveal(null);
    }
  }, []);

  // Подвод курсора к краю, Shift+колесо и закреплённые колонки (#1836).
  const [hovered, setHovered] = useState(false);
  const treeWidth = graphWidth(maxDepth);
  const { edge, stickyLayout } = useTableScrollAndSticky({
    containerRef,
    fields: layoutFields,
    mounted: !isLoading && !isMobile,
    extraLeadingWidthPx: treeWidth,
  });

  const openTask = useCallback(
    (row: TaskRow, rowEl: HTMLElement) => {
      openCard({ kind: 'task', id: row.task.id }, rowEl.getBoundingClientRect());
    },
    [openCard],
  );

  const taskRowMenu = useCallback(
    (row: TaskRow): RowMenuItem[] =>
      buildTaskRowMenu({
        row,
        canDelete: canManageAny || (meId !== undefined && row.task.creator.id === meId),
        onOpenCard: (ref) => openCard(ref),
        onDelete: setDeleteTarget,
      }),
    [canManageAny, meId, openCard],
  );

  // На мобильном (< 768px) показываем чистый одноколоночный список карточек
  // вместо широкой горизонтальной таблицы (#1283). Ошибку сети и признак фильтров
  // пробрасываем без сырого перебора `filter.state` (иначе `{ closedSlice: '14' }` ломал онбординг, #1970).
  if (isMobile) {
    const hasFilters =
      hasActiveFilters !== undefined ? hasActiveFilters : Boolean(search || typeId);
    return (
      <MobileTaskCardList
        tasks={visible.map((row) => row.task)}
        isLoading={isLoading}
        isFetchingNextPage={isFetchingNextPage}
        isError={isError}
        onRetry={() => void refetch()}
        hasFilters={hasFilters}
        mode={mode}
        onOpenTask={(id) => openCard({ kind: 'task', id })}
        onCreate={onCreate}
        onShowAllMine={onShowAllMine}
        onResetFilters={onResetFilters}
        containerRef={containerRef}
        sentinelRef={sentinelRef}
      />
    );
  }

  if (isLoading) {
    return (
      <div className="flex flex-col gap-2 p-4">
        {[0, 1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-12 w-full" />
        ))}
      </div>
    );
  }

  if (isError) {
    return (
      <div className="flex h-full items-center justify-center px-6">
        <Empty className="max-w-md flex-none rounded-2xl border border-border bg-card p-8">
          <EmptyTitle className="text-base">{ui.customFields.block.loadError}</EmptyTitle>
          <EmptyContent className="flex items-center justify-center">
            <Button variant="ghost" onClick={() => void refetch()}>
              {ui.customFields.block.retry}
            </Button>
          </EmptyContent>
        </Empty>
      </div>
    );
  }

  const effectiveHasActiveFilters = hasActiveFilters ?? false;
  const showEmpty =
    visible.length === 0 &&
    (effectiveHasActiveFilters || Boolean(onCreate) || mode === 'my_actions');

  return (
    // Островок массовых действий живёт ВНЕ скролл-контейнера таблицы:
    // висит над низом зоны, не уезжает со строками (#311).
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
        {/* Единый внутренний «лист» (`w-max min-w-full`): ResizeObserver следит за его
            шириной при ресайзе колонок, а строки/шапка не обрываются при скролле (#1836). */}
        <div data-table-sheet="" role="presentation" className="w-max min-w-full">
          <DataTableHeader
            inSheet
            fields={layoutFields}
            sort={serverSort ?? view.sort}
            headerChecked={headerChecked}
            hasActions={false}
            stickyLayout={stickyLayout}
            hasManualWidths={view.hasManualWidths}
            onTogglePin={view.togglePin}
            onResetWidths={view.resetWidths}
            onHideColumn={(fieldId) => view.toggleField(fieldId, false)}
            style={{ gridTemplateColumns }}
            afterLeading={<span />}
            onToggleAll={toggleAll}
            onResizeStart={onResizeStart}
            onResize={onResize}
            onResizeEnd={onResizeEnd}
            onAutoFit={onAutoFit}
            onCycleSort={
              onServerSortCycle
                ? (fieldId) => {
                    if (isServerSortable?.(fieldId)) onServerSortCycle(fieldId);
                    else view.cycleSort(fieldId);
                  }
                : view.cycleSort
            }
            isSortable={
              isServerSortable
                ? (field) => isServerSortable(field.id) || field.sortValue !== undefined
                : undefined
            }
            onReorder={view.commitOrder}
          />
          <TaskTreeRowsHost
            rows={visible}
            treeWidth={treeWidth}
            reveal={reveal}
            stickyActive={stickyLayout.active}
          >
            {visible.map((row) => (
              <TaskListRow
                key={row.task.id}
                row={row}
                isSelected={selected.has(row.task.id)}
                branchCollapsed={collapsed.has(row.task.id)}
                fields={layoutFields}
                gridTemplateColumns={gridTemplateColumns}
                stickyLayout={stickyLayout}
                onOpen={openTask}
                onHover={prefetch}
                onToggleSelected={toggle}
                onToggleBranch={toggleBranch}
                rowMenu={taskRowMenu}
              />
            ))}
          </TaskTreeRowsHost>
          {hasNextPage ? (
            <div ref={sentinelRef} className="flex justify-center py-3">
              <Skeleton className="h-8 w-48" />
            </div>
          ) : null}
          {/* Запас под островок: последняя строка не прячется под ним. */}
          {selected.size > 0 ? <div aria-hidden className="h-24" /> : null}
        </div>
      </div>
      {showEmpty ? (
        // Заглушка позиционируется по видимой области контейнера (вне широкого [data-table-sheet]),
        // чтобы на узком экране (1024px) всегда оставаться строго по центру (#1970).
        <div
          data-tasks-empty-overlay=""
          className="pointer-events-none absolute inset-x-0 top-16 z-10 flex justify-center px-6"
        >
          <TasksEmpty
            mode={mode}
            filtered={effectiveHasActiveFilters}
            onCreate={onCreate}
            onShowAllMine={onShowAllMine}
            onResetFilters={onResetFilters}
            className="pointer-events-auto"
          />
        </div>
      ) : null}
      <EdgeHints {...edge.hintProps} show={hovered} insetLeft={stickyLayout.pinnedWidthPx} />
      <TaskBulkIsland
        selectedIds={selectedIds}
        selectedTasks={visible.filter((row) => selected.has(row.task.id)).map((row) => row.task)}
        onClear={clear}
      />
      {deleteTarget ? (
        <TaskDeleteDialog taskId={deleteTarget} open onClose={() => setDeleteTarget(null)} />
      ) : null}
    </div>
  );
}
