import { ui, type TaskListItem, type TaskListMode } from '@nodus/contracts';

import { MobileTaskListView } from '../../../shared/tasks/mobile-task-list-view.js';
import { TasksEmpty } from './tasks-empty.js';

export interface MobileTaskCardListProps {
  /** Задачи, отфильтрованные и отсортированные в порядке списка. */
  tasks: readonly TaskListItem[];
  /** Идёт ли первичная загрузка. */
  isLoading: boolean;
  /** Идёт ли догрузка следующей страницы. */
  isFetchingNextPage: boolean;
  /** Применены ли фильтры или поиск. */
  hasFilters: boolean;
  /** Режим журнала («Мои действия» / «Все мои» / «Все»). */
  mode?: TaskListMode;
  /** Открытие карточки задачи. */
  onOpenTask: (taskId: string) => void;
  /** Создание новой задачи. */
  onCreate?: () => void;
  /** Переход в «Все мои» из пустого состояния. */
  onShowAllMine?: () => void;
  /** Ref контейнера скролла для `useInfiniteSentinel`. */
  containerRef: React.RefObject<HTMLDivElement | null>;
  /** Ref элемента-маяка бесконечной прокрутки. */
  sentinelRef: React.RefObject<HTMLDivElement | null>;
}

/**
 * Одноколоночный мобильный список карточек задач журнала «Задачи» (`< 768px`, #1283):
 * обёртка над общим `MobileTaskListView` с доменным пустым состоянием `TasksEmpty`.
 */
export function MobileTaskCardList({
  tasks,
  isLoading,
  isFetchingNextPage,
  hasFilters,
  mode,
  onOpenTask,
  onCreate,
  onShowAllMine,
  containerRef,
  sentinelRef,
}: MobileTaskCardListProps) {
  return (
    <MobileTaskListView
      tasks={tasks}
      isLoading={isLoading}
      isFetchingNextPage={isFetchingNextPage}
      onOpenTask={onOpenTask}
      containerRef={containerRef}
      sentinelRef={sentinelRef}
      empty={
        hasFilters ? (
          <p className="text-center text-sm text-muted-foreground">{ui.filters.notFound}</p>
        ) : (
          <TasksEmpty mode={mode} onCreate={onCreate} onShowAllMine={onShowAllMine} />
        )
      }
    />
  );
}
