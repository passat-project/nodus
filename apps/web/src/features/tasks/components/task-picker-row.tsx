import { Lock } from 'lucide-react';
import { taskHierarchyStrings, type TaskListItem } from '@nodus/contracts';
import { Checkbox } from '@nodus/ui/components/checkbox';
import { cn } from '@nodus/ui/lib/utils';

import { withoutPatronymic } from '../../../shared/lib/format.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import { TaskStatusBadge } from '../../../shared/ui/task-status-badge.js';
import { TaskTypeIcon } from '../../../shared/ui/task-type-icon.js';

/** Одна строка задачи в списке большого окна выбора `TaskPickerDialog` (#1965). */
export function TaskPickerRow({
  task,
  mode,
  checked,
  disabled,
  pending,
  onSelect,
  onToggle,
}: {
  task: TaskListItem;
  mode: 'single' | 'multiple';
  checked: boolean;
  disabled: boolean;
  pending: boolean;
  onSelect: () => void;
  onToggle: () => void;
}) {
  const h = taskHierarchyStrings;
  return (
    <div
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-disabled={disabled || undefined}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect();
        }
      }}
      className={cn(
        'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors focus-visible:bg-accent focus-visible:outline-none',
        disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer',
        checked ? 'bg-accent/70' : !disabled && 'hover:bg-accent/60',
      )}
    >
      {mode === 'multiple' ? (
        <Checkbox
          checked={checked}
          disabled={disabled || pending}
          aria-label={task.title}
          onClick={(e) => e.stopPropagation()}
          onCheckedChange={onToggle}
        />
      ) : null}
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted/60">
        <TaskTypeIcon type={task.type} className="size-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
            № {task.number}
          </span>
          <span className="truncate text-sm font-medium text-foreground">{task.title}</span>
        </span>
        <span className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
          {task.project?.visibility === 'secret' ? (
            <Lock className="size-[0.6rem] shrink-0" strokeWidth={1.75} />
          ) : null}
          <span className="truncate">{task.project ? task.project.name : h.pickerNoProject}</span>
        </span>
      </span>
      {task.assignee ? (
        <span title={withoutPatronymic(task.assignee.displayName)} className="shrink-0">
          <PersonAvatar
            name={task.assignee.displayName}
            avatarUrl={task.assignee.avatarUrl}
            className="size-6"
          />
        </span>
      ) : null}
      <TaskStatusBadge stage={task.stage} />
    </div>
  );
}
