import type { KeyboardEvent, MouseEvent, PointerEvent } from 'react';
import { Play, Square } from 'lucide-react';
import { ui, type RunningTimer, type TaskListItem } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { useAuthStore } from '../auth-store.js';
import { formatMinutes } from '../lib/format.js';
import { PauseGlyph } from '../ui/pause-glyph.js';
import {
  canUserLogTime,
  formatClockHm,
  formatClockHms,
  useLiveElapsedSeconds,
  useTaskActiveTimer,
} from './task-timer-live.js';
import { useActiveTimerControls, useQuickStartTimer } from './task-timer-mutations.js';
import { dispatchSmartTimerStart, isTimerStartBlockedState } from './timer-start-bridge.js';

/** Гасит всплытие клика/указателя, чтобы чип не открывал карточку и не запускал DnD. */
function stopBubble(event: MouseEvent | PointerEvent): void {
  event.stopPropagation();
}

/** Гасит всплытие Enter/Space, чтобы клавиатурная активация кнопок чипа не открывала строку таблицы (`Escape` всплывает). */
function stopActivationKey(event: KeyboardEvent): void {
  if (event.key === 'Enter' || event.key === ' ') {
    event.stopPropagation();
  }
}

/**
 * Живая капсула активного (идущего или на паузе) таймера (#1974):
 * монтируется ТОЛЬКО на 1 активной задаче, поэтому `dataUpdatedAt`, секундный интервал
 * и мутации паузы/возобновления/стопа не нагружают остальные строки и карточки.
 */
function ActiveTimerCapsule({
  taskId,
  timer,
  variant,
}: {
  taskId: string;
  timer: RunningTimer;
  variant: 'row' | 'card' | 'cell';
}) {
  const { dataUpdatedAt } = useTaskActiveTimer(taskId);
  const { pause, resume, stop } = useActiveTimerControls();
  const elapsedSec = useLiveElapsedSeconds(timer, dataUpdatedAt);
  const paused = timer.state === 'paused';
  const busy = pause.isPending || resume.isPending || stop.isPending;
  const isCard = variant === 'card';
  const isCompact = isCard || variant === 'cell';

  const hmsText = formatClockHms(elapsedSec);
  const displayText = paused ? formatClockHm(Math.floor(elapsedSec / 60)) : hmsText;
  const mainLabel = paused ? ui.tasks.timer.resume : ui.tasks.timer.pause;
  const mainTitle = paused
    ? `${mainLabel} (${ui.tasks.timer.pausedNow}: ${hmsText})`
    : `${mainLabel} (${ui.tasks.timer.activeNow}: ${hmsText})`;

  return (
    <span
      data-quick-timer="active"
      data-timer-state={paused ? 'paused' : 'running'}
      onClick={stopBubble}
      onPointerDown={stopBubble}
      onKeyDown={stopActivationKey}
      className={cn(
        'inline-flex shrink-0 items-center rounded-full border transition-colors duration-200',
        isCard ? 'h-[20px] shadow-xs' : 'h-6',
        paused
          ? 'border-warning/35 bg-warning-soft text-warning'
          : 'border-success/35 bg-success-soft text-success',
      )}
    >
      <button
        type="button"
        disabled={busy}
        onClick={(e) => {
          stopBubble(e);
          if (busy) return;
          if (paused) resume.mutate();
          else pause.mutate();
        }}
        aria-label={mainLabel}
        title={mainTitle}
        className={cn(
          'inline-flex h-full cursor-pointer items-center rounded-l-full font-mono whitespace-nowrap tabular-nums transition-[filter] hover:brightness-110 disabled:opacity-50',
          isCard
            ? 'gap-0.5 pr-1 pl-1.5 text-[10.5px] tracking-tight'
            : variant === 'cell'
              ? 'gap-1 pr-1 pl-1.5 text-label-xs tracking-tight'
              : 'gap-1 pr-1.5 pl-2 text-label-xs',
        )}
      >
        {!isCompact ? (
          <span
            aria-hidden
            className={cn(
              'size-1.5 shrink-0 rounded-full',
              paused ? 'bg-warning' : 'timer-rec-dot bg-success',
            )}
          />
        ) : null}
        {paused ? (
          <Play className="size-2.5 shrink-0 fill-current" strokeWidth={1.75} />
        ) : (
          <PauseGlyph className="size-2.5 shrink-0" />
        )}
        <span className={cn('optical-center', paused && 'opacity-75')}>{displayText}</span>
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={(e) => {
          stopBubble(e);
          if (!busy) stop.mutate();
        }}
        aria-label={ui.tasks.timer.stop}
        title={ui.tasks.timer.stop}
        className={cn(
          'inline-flex h-full cursor-pointer items-center rounded-r-full transition-[filter] hover:brightness-110 disabled:opacity-50',
          isCompact ? 'pr-1.5 pl-0.5' : 'pr-2 pl-1',
        )}
      >
        <Square className="size-2.5 shrink-0" strokeWidth={1.75} fill="currentColor" />
      </button>
    </span>
  );
}

/** Кнопка быстрого старта в покое: держит ровно 1 лёгкую fallback-мутацию и монтируется только при праве `canLogTime`. */
function IdleTimerButton({
  task,
  variant,
}: {
  task: TaskListItem;
  variant: 'row' | 'card' | 'cell';
}) {
  const start = useQuickStartTimer();
  const isCard = variant === 'card';
  const isCell = variant === 'cell';
  const hasSpent = task.spentMinutes > 0;
  const idleTime =
    isCard || isCell ? formatMinutes(task.spentMinutes) : formatClockHm(task.spentMinutes);
  const label = hasSpent || !isCard ? `${ui.tasks.timer.start}: ${idleTime}` : ui.tasks.timer.start;

  return (
    <button
      type="button"
      data-quick-timer="idle"
      disabled={start.isPending}
      onPointerDown={stopBubble}
      onKeyDown={stopActivationKey}
      onClick={(e) => {
        stopBubble(e);
        if (start.isPending) return;
        const handled = dispatchSmartTimerStart({
          id: task.id,
          number: task.number,
          title: task.title,
          stageSystemState: task.stage?.systemState,
        });
        if (!handled) {
          start.mutate({ task: { id: task.id, number: task.number, title: task.title } });
        }
      }}
      aria-label={label}
      title={label}
      className={cn(
        'inline-flex shrink-0 cursor-pointer items-center justify-center rounded-full border font-mono whitespace-nowrap tabular-nums transition-[opacity,background-color,color,border-color] duration-150 hover:border-primary/45 hover:bg-primary/12 hover:text-primary focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50',
        isCell
          ? /* В покое — спокойное время без рамки на фиксированной X-оси; при ховере вокруг ТЕХ ЖЕ цифр без сдвига (Δx = 0) проявляется окантовка и ▶ справа (#2028) */
            'h-6 gap-1 border-transparent bg-transparent px-1.5 text-label-sm text-muted-foreground group-focus-within/row:border-border/80 group-focus-within/row:bg-surface-raised group-focus-within/row:text-foreground group-focus-within/row:shadow-xs group-hover/row:border-border/80 group-hover/row:bg-surface-raised group-hover/row:text-foreground group-hover/row:shadow-xs'
          : isCard
            ? hasSpent
              ? 'h-[20px] gap-0.5 border-transparent bg-transparent px-1.5 text-[10.5px] tracking-tight text-muted-foreground group-focus-within/bcard:border-border/80 group-focus-within/bcard:bg-surface-raised group-hover/bcard:border-border/80 group-hover/bcard:bg-surface-raised group-hover/bcard:text-foreground'
              : 'size-[20px] border-border/80 bg-surface-raised/95 text-muted-foreground opacity-0 shadow-xs group-focus-within/bcard:opacity-100 group-hover/bcard:opacity-100'
            : 'h-6 gap-1 border-border/80 bg-surface-raised/95 px-2 text-label-xs text-muted-foreground opacity-0 shadow-xs group-focus-within/row:opacity-100 group-hover/row:opacity-100',
      )}
    >
      {isCell ? (
        <>
          {hasSpent ? (
            <span className="optical-center">{idleTime}</span>
          ) : (
            <span className="relative inline-flex items-center">
              <span aria-hidden className="invisible">
                {idleTime}
              </span>
              <span className="optical-center absolute left-0 transition-opacity duration-150 group-focus-within/row:opacity-0 group-hover/row:opacity-0">
                —
              </span>
              <span className="optical-center absolute left-0 opacity-0 transition-opacity duration-150 group-focus-within/row:opacity-100 group-hover/row:opacity-100">
                {idleTime}
              </span>
            </span>
          )}
          <Play
            className="size-2.5 shrink-0 fill-current opacity-0 transition-opacity duration-150 group-focus-within/row:opacity-100 group-hover/row:opacity-100"
            strokeWidth={1.75}
          />
        </>
      ) : (
        <>
          <Play
            className={cn(
              'size-2.5 shrink-0 fill-current',
              isCard && hasSpent && 'opacity-55 transition-opacity group-hover/bcard:opacity-100',
            )}
            strokeWidth={1.75}
          />
          {!isCard || hasSpent ? <span className="optical-center">{idleTime}</span> : null}
        </>
      )}
    </button>
  );
}

/**
 * Быстрый чип-таймер для строки списка подзадач (`variant="row"`) и карточки канбана
 * (`variant="card"`, #1974). Читает только `{ data }` из `useTaskActiveTimer`, не
 * подписываясь на `dataUpdatedAt` на неактивных задачах (0 лишних ре-рендеров).
 */
export function TaskQuickTimerChip({
  task,
  variant = 'row',
}: {
  task: TaskListItem;
  variant?: 'row' | 'card';
}) {
  const user = useAuthStore((s) => s.user);
  const { data: activeTimer } = useTaskActiveTimer(task.id);

  if (activeTimer) {
    return <ActiveTimerCapsule taskId={task.id} timer={activeTimer} variant={variant} />;
  }

  if (!canUserLogTime(task, user)) return null;
  if (isTimerStartBlockedState(task.stage?.systemState)) return null;

  return <IdleTimerButton task={task} variant={variant} />;
}

/**
 * Интерактивная ячейка колонки «Время» в таблицах задач (#1974, #2028):
 * - при активном таймере (идёт / на паузе) показывает живую капсулу управления;
 * - в покое показывает спокойное затраченное время (`16:00` или `—`), а при наведении
 *   или фокусе строки плавно сменяется на кнопку быстрого старта `[▶ 16:00]` в той же
 *   колонке (таймеры выровнены строго в линию, названия и `💬 +N` не затрагиваются).
 */
export function TaskSpentTimerCell({
  task,
  className,
}: {
  task: TaskListItem;
  className?: string;
}) {
  const user = useAuthStore((s) => s.user);
  const { data: activeTimer } = useTaskActiveTimer(task.id);

  if (activeTimer) {
    return <ActiveTimerCapsule taskId={task.id} timer={activeTimer} variant="cell" />;
  }

  const canStart = canUserLogTime(task, user) && !isTimerStartBlockedState(task.stage?.systemState);
  if (canStart) {
    return (
      <span data-spent-timer-cell="" className="inline-flex items-center">
        <IdleTimerButton task={task} variant="cell" />
      </span>
    );
  }

  if (task.spentMinutes > 0) {
    return (
      <span
        className={cn(
          'px-[7px] font-mono whitespace-nowrap tabular-nums',
          className ?? 'text-label-sm',
        )}
      >
        {formatMinutes(task.spentMinutes)}
      </span>
    );
  }
  return <span className={cn('px-[7px] text-muted-foreground', className)}>—</span>;
}
