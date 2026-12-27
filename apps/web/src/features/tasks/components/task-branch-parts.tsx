import type { TaskRelation } from '@nodus/contracts';
import { ErrorCode, errorMessages, ui } from '@nodus/contracts';
import { Empty, EmptyTitle } from '@nodus/ui/components/empty';
import { Input } from '@nodus/ui/components/input';
import { Skeleton } from '@nodus/ui/components/skeleton';

import { ApiError } from '../../../shared/api-client.js';
import { useTaskRelations } from '../api/tasks-api.js';

/** Вкладка «Связи» навигатора задачи: клик переходит заменой в ту же карточку. */
export function TaskBranchRelationsTab({
  currentId,
  onNavigate,
}: {
  currentId: string;
  onNavigate: (id: string) => void;
}) {
  const { data, isLoading, error } = useTaskRelations(currentId);
  // Потеря доступа к задаче (#1910): не показываем кэшированные связи при 403/404.
  const isRevoked = error instanceof ApiError && (error.status === 404 || error.status === 403);
  const items = isRevoked ? [] : (data?.items ?? []);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-2">
      {isRevoked ? (
        <div className="flex h-full items-center justify-center p-4 text-center text-xs text-muted-foreground">
          {errorMessages[ErrorCode.NOT_FOUND]}
        </div>
      ) : isLoading ? (
        <div className="flex flex-col gap-2 p-1">
          <Skeleton className="h-6 w-full" />
          <Skeleton className="h-6 w-4/5" />
        </div>
      ) : items.length === 0 ? (
        <div className="flex h-full items-center justify-center">
          <Empty>
            <EmptyTitle>{ui.tasks.relationsEmpty}</EmptyTitle>
          </Empty>
        </div>
      ) : (
        items.map((relation: TaskRelation) => (
          <button
            key={relation.id}
            type="button"
            onClick={() => onNavigate(relation.task.id)}
            className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-sm text-secondary-foreground transition-colors hover:bg-accent/50"
          >
            <span className="min-w-0 flex-1 truncate">{relation.task.title}</span>
            <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
              {relation.task.number}
            </span>
          </button>
        ))
      )}
    </div>
  );
}

/** Инлайн-строка быстрого добавления подзадачи к узлу дерева. */
export function TaskBranchInlineAdd({
  depth,
  draft,
  onDraft,
  onSubmit,
  onCancel,
}: {
  depth: number;
  draft: string;
  onDraft: (v: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  return (
    <div style={{ marginLeft: depth * 14 }} className="py-1 pl-1.5">
      <Input
        autoFocus
        value={draft}
        onChange={(e) => onDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            onSubmit();
          }
          if (e.key === 'Escape') {
            // Инлайн-редактор гасит Esc сам: иначе клавиша всплывает до карточки.
            e.preventDefault();
            e.stopPropagation();
            onCancel();
          }
        }}
        onBlur={onCancel}
        placeholder={ui.tasks.subtaskPlaceholder}
        className="h-7 text-sm"
      />
    </div>
  );
}
