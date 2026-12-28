import type { TaskListItem, TaskListMode } from '@nodus/contracts';

import { MobileTaskListView } from '../../../shared/tasks/mobile-task-list-view.js';
import { TasksEmpty } from './tasks-empty.js';

export interface MobileTaskCardListProps {
  /** Задачи, отфильтрованные и отсортированные в порядке списка. */
  tasks: readonly TaskListItem[];
  /** Идёт ли первичная загрузка. */
  isLoading: boolean;
  /** Идёт ли догрузка следующей страницы. */
  isFetchingNextPage: boolean;
  /** Ошибка загрузки списка задач (#1970). */
  isError?: boolean;
  /** Повторный запрос при ошибке загрузки (#1970). */
  onRetry?: () => void;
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
  /** Сброс поиска, фильтров, роли и типа (#1970). */
  onResetFilters?: () => void;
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
  isError = false,
  onRetry,
  hasFilters,
  mode,
  onOpenTask,
  onCreate,
  onShowAllMine,
  onResetFilters,
  containerRef,
  sentinelRef,
}: MobileTaskCardListProps) {
  return (
    <MobileTaskListView
      tasks={tasks}
      isLoading={isLoading}
      isFetchingNextPage={isFetchingNextPage}
      isError={isError}
      onRetry={onRetry}
      onOpenTask={onOpenTask}
      containerRef={containerRef}
      sentinelRef={sentinelRef}
      empty={
        <TasksEmpty
          mode={mode}
          filtered={hasFilters}
          onCreate={onCreate}
          onShowAllMine={onShowAllMine}
          onResetFilters={onResetFilters}
        />
      }
    />
  );
}
