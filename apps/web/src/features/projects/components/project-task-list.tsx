import { useRef } from 'react';
import { useOpenCard } from '../../../app/shell/use-card-stack.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { MobileTaskListView } from '../../../shared/tasks/mobile-task-list-view.js';
import { DataTable } from '../../../shared/views/data-table.js';
import type { ActiveListFilter } from '../../../shared/views/list-filters.js';
import type { ListExtParams } from '../../../shared/views/list-ext/list-ext-query.js';
import { useInfiniteSentinel } from '../../../shared/views/use-infinite-sentinel.js';
import { useFilteredList } from '../../../shared/views/use-list-toolbar.js';
import { useTaskTableFields } from '../../../shared/views/task-table-fields.js';
import type { TaskListItem } from '@nodus/contracts';
import { useProjectTaskPages } from '../api/projects-api.js';

/** Вид «Список» карточки проекта: те же задачи (фильтр projectId, плейбук
 *  §3.3) канонической таблицей на общей машине shared/views — свой ключ
 *  вида `projects.tasks` (отдельная память колонок от журнала задач).
 *  Открытие — карточка задачи ПОВЕРХ карточки проекта (стек, ADR-0009).
 *  Реестр колонок — хук: атрибуты портала (#632) приходят с сервера, поэтому
 *  реестр меняется вместе с ними; «Проект» по умолчанию скрыт — список
 *  открыт в контексте проекта. */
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
  const { data, isLoading, hasNextPage, isFetchingNextPage, fetchNextPage } = useProjectTaskPages(
    projectId,
    search,
    extParams,
  );
  const openCard = useOpenCard();
  const fields = useTaskTableFields({ projectVisible: false });

  const items = data?.pages.flatMap((p) => p.items) ?? [];
  const rows = useFilteredList(items, filter);

  useInfiniteSentinel(containerRef, sentinelRef, {
    hasNextPage,
    isFetchingNextPage,
    onLoadMore: () => void fetchNextPage(),
  });

  if (isMobile) {
    return (
      <MobileTaskListView
        tasks={rows}
        isLoading={isLoading}
        isFetchingNextPage={isFetchingNextPage}
        showProject={false}
        onOpenTask={(taskId) => openCard({ kind: 'task', id: taskId })}
        containerRef={containerRef}
        sentinelRef={sentinelRef}
      />
    );
  }

  return (
    <DataTable
      viewKey="projects.tasks"
      /* Массовых действий нет — выбор строк не предлагаем (#962). */
      selectable={false}
      defs={fields}
      rows={rows}
      rowKey={(task) => task.id}
      isLoading={isLoading}
      hasNextPage={hasNextPage}
      isFetchingNextPage={isFetchingNextPage}
      onLoadMore={() => void fetchNextPage()}
      onOpenRow={(task, rowEl) =>
        openCard({ kind: 'task', id: task.id }, rowEl.getBoundingClientRect())
      }
    />
  );
}
