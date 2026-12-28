import { Flag, Mail, MessageSquare, Paperclip, SquareCheckBig } from 'lucide-react';
import { ui, type RunningTimerState, type TaskListItem } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { formatMinutes } from '../../lib/format.js';
import { TaskLiveSpentCell } from '../../tasks/task-quick-timer-chip.js';
import { DeadlineChip } from '../deadline-chip.js';
import { BoardNonStickyTooltip } from './board-card-people.js';

/**
 * Верхняя строка шапки карточки канбана (`[data-card-top]`):
 * слева тихий номер `№1042` (`11px`) и значок источника, справа крупный флажок приоритета
 * (`size-3.5`) и компактный чип крайнего срока (`DeadlineChip compact`).
 */
export function BoardCardTopRow({
  task,
  showNumber,
  showSource,
  showDeadline,
  priority,
}: {
  task: TaskListItem;
  showNumber: boolean;
  showSource: boolean;
  showDeadline: boolean;
  priority: 'high' | 'urgent' | null;
}) {
  return (
    <span data-card-top="" className="flex min-w-0 items-center justify-between gap-1">
      <span className="flex shrink-0 items-center gap-1">
        {showNumber ? (
          <span className="font-mono text-[11px] text-muted-foreground/70 tabular-nums">
            <span className="optical-center">№{task.number}</span>
          </span>
        ) : null}
        {showSource ? (
          <BoardNonStickyTooltip
            label={task.source === 'letter' ? ui.tasks.fromLetter : ui.tasks.fromChat}
          >
            <span className="inline-flex shrink-0 items-center">
              {task.source === 'letter' ? (
                <Mail className="size-3 text-info/75" aria-label={ui.tasks.fromLetter} />
              ) : (
                <MessageSquare className="size-3 text-info/75" aria-label={ui.tasks.fromChat} />
              )}
            </span>
          </BoardNonStickyTooltip>
        ) : null}
      </span>

      <span className="ml-auto flex shrink-0 items-center gap-1">
        {priority ? (
          <BoardNonStickyTooltip label={ui.tasks.priority[priority]}>
            <span
              role="img"
              className={cn(
                'inline-flex shrink-0 items-center',
                priority === 'urgent' ? 'text-danger' : 'text-warning',
              )}
              aria-label={ui.tasks.priority[priority]}
            >
              <Flag className="size-3.5" strokeWidth={2} />
            </span>
          </BoardNonStickyTooltip>
        ) : null}
        {showDeadline ? (
          <DeadlineChip
            compact
            deadline={task.deadline}
            state={task.stage.systemState}
            className="shrink-0"
          />
        ) : null}
      </span>
    </span>
  );
}

/** Счётчики карточки канбана: файлы карточки, сообщения чата и затраченное время. */
export function BoardCardCounters({
  task,
  attachmentsCount,
  commentsCount,
  spentMinutes,
  showAttachments,
  showComments,
  showSpent,
  timerState = null,
  hideSpentOnHover = false,
  hideSpentWhenActive = false,
}: {
  task?: TaskListItem;
  attachmentsCount: number;
  commentsCount: number;
  spentMinutes: number;
  showAttachments: boolean;
  showComments: boolean;
  showSpent: boolean;
  timerState?: RunningTimerState | null;
  /** Скрывает статичное время на ховере, если поверх него в этой строке встаёт кнопка таймера. */
  hideSpentOnHover?: boolean;
  /** Скрывает статичное время, когда в этой же строке поверх лежит активная капсула таймера. */
  hideSpentWhenActive?: boolean;
}) {
  const activeHere = timerState !== null;
  const renderSpent = showSpent && !(activeHere && hideSpentWhenActive);
  if (!showAttachments && !showComments && !renderSpent) return null;
  return (
    <span className="ml-auto flex shrink-0 items-center gap-2 font-mono text-label-xs text-muted-foreground tabular-nums">
      {showAttachments ? (
        <span className="inline-flex items-center gap-0.5">
          <Paperclip className="size-3 shrink-0" />
          <span className="optical-center">{attachmentsCount}</span>
        </span>
      ) : null}
      {showComments ? (
        <span className="inline-flex items-center gap-1">
          <MessageSquare className="size-3 shrink-0" />
          <span className="optical-center">{commentsCount}</span>
        </span>
      ) : null}
      {renderSpent ? (
        activeHere && task ? (
          <TaskLiveSpentCell task={task} className="optical-center" />
        ) : (
          <span
            className={cn(
              'optical-center transition-opacity duration-150',
              hideSpentOnHover && 'group-hover/bcard:opacity-0 group-focus-within/bcard:opacity-0',
            )}
          >
            {formatMinutes(spentMinutes)}
          </span>
        )
      ) : null}
    </span>
  );
}

/** Компактная полоса прогресса чек-листа в карточке канбана. */
export function BoardCardChecklistBar({ done, total }: { done: number; total: number }) {
  return (
    <>
      <span className="inline-flex shrink-0 items-center gap-1">
        <SquareCheckBig className="size-3 shrink-0" />
        <span className="optical-center">
          {done}/{total}
        </span>
      </span>
      <span className="h-[3px] min-w-5 flex-1 overflow-hidden rounded-full bg-edge/30">
        <span
          className="block h-full rounded-full bg-primary"
          style={{ width: `${Math.round((done / total) * 100)}%` }}
        />
      </span>
    </>
  );
}
