import type { ReactNode, RefObject } from 'react';
import { AlertCircle } from 'lucide-react';
import { ui, type TaskListItem } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@nodus/ui/components/empty';
import { Skeleton } from '@nodus/ui/components/skeleton';

import { MobileTaskItem } from './mobile-task-item.js';

export interface MobileTaskListViewProps {
  /** Задачи, отфильтрованные и отсортированные в порядке списка. */
  tasks: readonly TaskListItem[];
  /** Идёт ли первичная загрузка. */
  isLoading: boolean;
  /** Идёт ли догрузка следующей страницы. */
  isFetchingNextPage: boolean;
  /** Ошибка загрузки списка задач (W9-18). */
  isError?: boolean;
  /** Повторный запрос при ошибке загрузки (W9-18). */
  onRetry?: () => void;
  /** Показывать ли имя проекта в верхней строке карточки (внутри проекта можно скрыть). */
  showProject?: boolean;
  /** Содержимое пустого состояния, когда задач нет. */
  empty?: ReactNode;
  /** Открытие карточки задачи. */
  onOpenTask: (taskId: string) => void;
  /** Ref контейнера скролла для `useInfiniteSentinel`. */
  containerRef: RefObject<HTMLDivElement | null>;
  /** Ref элемента-маяка бесконечной прокрутки. */
  sentinelRef: RefObject<HTMLDivElement | null>;
}

/**
 * Общий одноколоночный мобильный список карточек задач (`< 768px`, #1283):
 * переиспользуется в журнале «Задачи», вкладке «Задачи» проекта и карточке
 * сотрудника без перекрёстных импортов между фичами (I6).
 */
export function MobileTaskListView({
  tasks,
  isLoading,
  isFetchingNextPage,
  isError = false,
  onRetry,
  showProject = true,
  empty,
  onOpenTask,
  containerRef,
  sentinelRef,
}: MobileTaskListViewProps) {
  if (isLoading) {
    return (
      <div className="flex flex-col gap-2 px-4">
        {[0, 1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-16 w-full rounded-lg" />
        ))}
      </div>
    );
  }

  if (isError) {
    return (
      <div className="flex h-full items-center justify-center p-4">
        <Empty className="border-0">
          <EmptyMedia variant="icon">
            <AlertCircle className="size-4" />
          </EmptyMedia>
          <EmptyHeader>
            <EmptyTitle>{ui.common.loadError}</EmptyTitle>
          </EmptyHeader>
          {onRetry ? (
            <EmptyContent>
              <Button variant="ghost" size="sm" onClick={onRetry}>
                {ui.common.retry}
              </Button>
            </EmptyContent>
          ) : null}
        </Empty>
      </div>
    );
  }

  if (tasks.length === 0) {
    return (
      <div className="flex h-full items-center justify-center p-4">
        {empty ?? (
          <p className="text-center text-sm text-muted-foreground">{ui.filters.notFound}</p>
        )}
      </div>
    );
  }

  return (
    <div ref={containerRef} className="h-full overflow-y-auto px-3 pt-3 pb-24">
      <div className="flex flex-col gap-3">
        {tasks.map((task) => (
          <MobileTaskItem key={task.id} task={task} showProject={showProject} onOpen={onOpenTask} />
        ))}
      </div>
      <div ref={sentinelRef} className="h-4 w-full" aria-hidden />
      {isFetchingNextPage ? (
        <div className="py-2 text-center text-xs text-muted-foreground">{ui.common.loading}</div>
      ) : null}
    </div>
  );
}
