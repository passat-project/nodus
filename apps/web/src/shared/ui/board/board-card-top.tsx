import { Flag, Mail, MessageSquare, SquareCheckBig } from 'lucide-react';
import { ui, type TaskListItem } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { DeadlineChip } from '../deadline-chip.js';
import { BoardNonStickyTooltip } from './board-card-people.js';

/**
 * Верхняя строка шапки карточки канбана (`[data-card-top]`):
 * слева тихий номер `№1042` (`11px`) и значок источника, справа крупный флажок приоритета
 * (`size-3.5`) и компактный чип крайнего срока (`DeadlineChip compact`).
 * `flex-wrap` защищает узкую карточку (`240px`) от обрезки и вылезания за край,
 * когда крайний срок в другом году отображается с полным годом `ДД.ММ.ГГГГ, ЧЧ:ММ` (#2078).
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
    <span
      data-card-top=""
      className="flex min-w-0 flex-wrap items-center justify-between gap-x-1 gap-y-0.5"
    >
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

      <span className="ml-auto flex min-w-0 items-center gap-1">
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
          <DeadlineChip compact deadline={task.deadline} state={task.stage.systemState} />
        ) : null}
      </span>
    </span>
  );
}

/**
 * Компактная полоса прогресса чек-листа в карточке канбана:
 * на узкой карточке (колонка `240px`, content-box ~`198px`) сама полоска скрыта,
 * остаётся только счётчик `99/99`, освобождая место для вложений и таймера;
 * начиная с колонки `280px` (content-box ~`238px`, порог `@[225px]/bcard`)
 * полоска плавно появляется.
 */
export function BoardCardChecklistBar({
  done,
  total,
  hideBarOnNarrow = false,
}: {
  done: number;
  total: number;
  /** Скрывать визуальную полоску прогресса на узкой карточке (content-box `< 225px`). */
  hideBarOnNarrow?: boolean;
}) {
  return (
    <>
      <span data-card-checklist-count="" className="inline-flex shrink-0 items-center gap-0.5">
        <SquareCheckBig className="size-3 shrink-0" />
        <span className="optical-center">
          {done}/{total}
        </span>
      </span>
      <span
        data-card-checklist-bar=""
        className={cn(
          'h-[3px] min-w-4 flex-1 overflow-hidden rounded-full bg-edge/30',
          hideBarOnNarrow && 'hidden @min-[225px]/bcard:block',
        )}
      >
        <span
          className="block h-full rounded-full bg-primary"
          style={{ width: `${Math.round((done / total) * 100)}%` }}
        />
      </span>
    </>
  );
}
