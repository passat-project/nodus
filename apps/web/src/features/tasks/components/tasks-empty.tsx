import { CheckCircle2, ListTodo, Plus, RotateCcw, SearchX } from 'lucide-react';
import { ui, type TaskListMode } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@nodus/ui/components/empty';
import { cn } from '@nodus/ui/lib/utils';

/**
 * Пустое состояние «Задач» (#311, #438, #1970):
 * - при сужении выборки поиском/фильтром/ролью/типом (`filtered`) — «Ничего не найдено»
 *   и кнопка «Сбросить фильтры»;
 * - в режиме «Мои действия» без дополнительных фильтров — «Всё разобрано» и переход в «Все мои»;
 * - у нового пользователя без задач — онбординг и кнопка «Создать задачу».
 */
export function TasksEmpty({
  onCreate,
  mode,
  onShowAllMine,
  filtered = false,
  onResetFilters,
  className,
}: {
  onCreate?: () => void;
  mode?: TaskListMode;
  onShowAllMine?: () => void;
  /** Признак того, что выборка пуста из-за поиска, фильтров, роли или типа (#1970). */
  filtered?: boolean;
  /** Сброс поиска, фильтров, роли и типа (#1970). */
  onResetFilters?: () => void;
  className?: string;
}) {
  if (filtered) {
    return (
      <Empty
        className={cn('max-w-md flex-none rounded-2xl border border-border bg-card p-8', className)}
      >
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <SearchX strokeWidth={1.75} />
          </EmptyMedia>
          <EmptyTitle className="text-base">{ui.filters.notFound}</EmptyTitle>
          <EmptyDescription>{ui.tasks.filteredEmptyText}</EmptyDescription>
        </EmptyHeader>
        {onResetFilters ? (
          <EmptyContent className="flex flex-wrap items-center justify-center gap-2">
            <Button onClick={onResetFilters}>
              <RotateCcw data-icon="inline-start" />
              {ui.tasks.resetFilters}
            </Button>
          </EmptyContent>
        ) : null}
      </Empty>
    );
  }

  const myActions = mode === 'my_actions';
  return (
    <Empty
      className={cn('max-w-md flex-none rounded-2xl border border-border bg-card p-8', className)}
    >
      <EmptyHeader>
        <EmptyMedia variant="icon">
          {myActions ? <CheckCircle2 strokeWidth={1.75} /> : <ListTodo strokeWidth={1.75} />}
        </EmptyMedia>
        <EmptyTitle className="text-base">
          {myActions ? ui.tasks.myActionsEmptyTitle : ui.tasks.boardEmptyTitle}
        </EmptyTitle>
        <EmptyDescription>
          {myActions ? ui.tasks.myActionsEmptyText : ui.tasks.boardEmptyText}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent className="flex flex-wrap items-center justify-center gap-2">
        {myActions && onShowAllMine ? (
          <Button variant="ghost" onClick={onShowAllMine}>
            {ui.tasks.showAllMine}
          </Button>
        ) : null}
        {onCreate ? (
          <Button onClick={onCreate}>
            <Plus data-icon="inline-start" />
            {ui.tasks.createTask}
          </Button>
        ) : null}
      </EmptyContent>
    </Empty>
  );
}
