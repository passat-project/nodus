import { CheckCircle2, ListTodo, Plus } from 'lucide-react';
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
 * Пустое состояние «Задач» (#311, #438):
 * - в режиме «Мои действия» — «Всё разобрано» и быстрый переход в «Все мои»;
 * - в остальных режимах — пояснение и кнопка «Создать задачу».
 */
export function TasksEmpty({
  onCreate,
  mode,
  onShowAllMine,
  className,
}: {
  onCreate?: () => void;
  mode?: TaskListMode;
  onShowAllMine?: () => void;
  className?: string;
}) {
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
          <Button variant="outline" onClick={onShowAllMine}>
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
