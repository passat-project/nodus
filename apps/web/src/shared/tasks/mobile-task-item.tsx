import { Clock, MessageSquare } from 'lucide-react';
import { ui, type TaskListItem } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { formatDurationClock } from '../lib/minutes.js';
import { stageTone } from '../ui/board/stage-tone.js';
import { DeadlineChip } from '../ui/deadline-chip.js';
import { PersonAvatar } from '../ui/person-avatar.js';
import { ProjectIdentityIcon } from '../ui/project-identity-icon.js';
import { ProcessTypeGlyph } from '../workflow/process-type-icon.js';

/** Карточка задачи телефона (#1283): полоса цвета типа по левому краю, как у карточек доски. */
export function MobileTaskItem({
  task,
  showProject,
  onOpen,
}: {
  task: TaskListItem;
  showProject: boolean;
  onOpen: (id: string) => void;
}) {
  const tone = stageTone[task.stage.color] ?? stageTone.neutral;
  const typeTone = (task.type && stageTone[task.type.color]) ?? stageTone.neutral;
  const hasFooter = Boolean(
    task.assignee || task.deadline || task.spentMinutes || task.commentsCount,
  );
  return (
    <button
      type="button"
      data-mobile-task=""
      onClick={() => onOpen(task.id)}
      className="relative flex w-full flex-col gap-2.5 overflow-hidden rounded-[14px] border border-input bg-card py-3.5 pr-4 pl-5 text-left transition-colors active:bg-accent/60"
    >
      <span aria-hidden className={cn('absolute inset-y-0 left-0 w-[4px]', typeTone.dot)} />
      <span className="flex min-w-0 items-center justify-between gap-3">
        <span
          className={cn(
            'inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] leading-tight font-semibold',
            tone.chip,
          )}
        >
          <span className={cn('size-1.5 shrink-0 rounded-full', tone.dot)} />
          <span className="truncate">{task.stage.name}</span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground">
          {task.type ? (
            <ProcessTypeGlyph icon={task.type.icon} className="size-4 shrink-0" />
          ) : null}
          <span className="font-mono text-[12px] tabular-nums">#{task.number}</span>
        </span>
      </span>
      <span className="text-[17px] leading-snug font-semibold tracking-tight break-words text-foreground">
        {task.title}
      </span>
      {showProject && task.project ? (
        <span className="flex items-center gap-1.5 text-[13px] text-muted-foreground">
          <ProjectIdentityIcon color={task.project.color} className="size-5 shrink-0" />
          <span className="truncate">{task.project.name}</span>
        </span>
      ) : null}
      {hasFooter ? (
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border pt-2.5">
          {task.assignee ? (
            <span className="mr-auto inline-flex min-w-0 items-center gap-2 text-[13px] font-medium">
              <PersonAvatar
                name={task.assignee.displayName}
                avatarUrl={task.assignee.avatarUrl}
                decorative
                className="size-6 shrink-0"
              />
              <span className="truncate">{task.assignee.displayName}</span>
            </span>
          ) : null}
          {task.deadline ? (
            <DeadlineChip deadline={task.deadline} state={task.stage.systemState} compact />
          ) : null}
          {task.spentMinutes ? (
            <span
              aria-label={ui.tasks.timeTitle}
              className="inline-flex items-center gap-1 text-xs text-muted-foreground tabular-nums"
            >
              <Clock className="size-3.5" />
              {formatDurationClock(task.spentMinutes)}
            </span>
          ) : null}
          {task.commentsCount ? (
            <span
              aria-label={ui.nav.chat}
              className="inline-flex items-center gap-1 text-xs text-muted-foreground tabular-nums"
            >
              <MessageSquare className="size-3.5" />
              {task.commentsCount}
            </span>
          ) : null}
        </span>
      ) : null}
    </button>
  );
}
