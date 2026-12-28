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
  variant: 'row' | 'card';
}) {
  const { dataUpdatedAt } = useTaskActiveTimer(taskId);
  const { pause, resume, stop } = useActiveTimerControls();
  const elapsedSec = useLiveElapsedSeconds(timer, dataUpdatedAt);
  const paused = timer.state === 'paused';
  const busy = pause.isPending || resume.isPending || stop.isPending;
  const isCard = variant === 'card';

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
        'pointer-events-auto inline-flex shrink-0 items-center rounded-full border transition-colors duration-200',
        isCard ? 'h-[22px] shadow-xs' : 'h-6',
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
          'inline-flex h-full cursor-pointer items-center gap-1 rounded-l-full font-mono whitespace-nowrap tabular-nums transition-[filter] hover:brightness-110 disabled:opacity-50',
          isCard ? 'pr-1 pl-1.5 text-[11px]' : 'pr-1.5 pl-2 text-label-xs',
        )}
      >
        {!isCard ? (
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
          isCard ? 'pr-1.5 pl-0.5' : 'pr-2 pl-1',
        )}
      >
        <Square className="size-2.5 shrink-0" strokeWidth={1.75} fill="currentColor" />
      </button>
    </span>
  );
}

/** Кнопка быстрого старта в покое: держит ровно 1 лёгкую fallback-мутацию и монтируется только при праве `canLogTime`. */
function IdleTimerButton({ task, variant }: { task: TaskListItem; variant: 'row' | 'card' }) {
  const start = useQuickStartTimer();
  const isCard = variant === 'card';
  const hasSpent = task.spentMinutes > 0;
  const idleTime = isCard ? formatMinutes(task.spentMinutes) : formatClockHm(task.spentMinutes);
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
        'pointer-events-auto inline-flex shrink-0 cursor-pointer items-center justify-center rounded-full border border-border/80 bg-surface-raised/95 font-mono whitespace-nowrap text-muted-foreground tabular-nums shadow-xs transition-[opacity,background-color,color,border-color] duration-150 hover:border-primary/40 hover:bg-primary/10 hover:text-primary focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50',
        isCard
          ? hasSpent
            ? 'h-[22px] gap-1 px-1.5 text-[11px] opacity-0 group-hover/bcard:opacity-100 group-focus-within/bcard:opacity-100'
            : 'size-[22px] opacity-0 group-hover/bcard:opacity-100 group-focus-within/bcard:opacity-100'
          : 'h-6 gap-1 px-2 text-label-xs opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100',
      )}
    >
      <Play
        className={cn('shrink-0 fill-current', isCard ? 'size-2.5' : 'size-2.5')}
        strokeWidth={1.75}
      />
      {!isCard || hasSpent ? <span className="optical-center">{idleTime}</span> : null}
    </button>
  );
}

/**
 * Быстрый чип-таймер для строки списка задач (`variant="row"`) и карточки канбана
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

/** Листовой компонент живой ячейки «Затрачено»: монтируется только на 1 активной задаче. */
function TaskLiveSpentActive({
  taskId,
  spentMinutes,
  timer,
  className,
}: {
  taskId: string;
  spentMinutes: number;
  timer: RunningTimer;
  className?: string;
}) {
  const { dataUpdatedAt } = useTaskActiveTimer(taskId);
  const elapsedSec = useLiveElapsedSeconds(timer, dataUpdatedAt);
  const liveMinutes = spentMinutes + Math.round(elapsedSec / 60);
  const paused = timer.state === 'paused';

  return (
    <span
      className={cn(
        'font-mono font-medium whitespace-nowrap tabular-nums',
        className ?? 'text-label-sm',
        paused ? 'text-warning' : 'text-success',
      )}
    >
      {formatMinutes(liveMinutes)}
    </span>
  );
}

/**
 * Живая ячейка колонки «Затрачено» в таблицах задач и карточке канбана (#1974):
 * на неактивной задаче читает только `{ data }` без `dataUpdatedAt` и без интервалов.
 */
export function TaskLiveSpentCell({ task, className }: { task: TaskListItem; className?: string }) {
  const { data: activeTimer } = useTaskActiveTimer(task.id);

  if (activeTimer) {
    return (
      <TaskLiveSpentActive
        taskId={task.id}
        spentMinutes={task.spentMinutes}
        timer={activeTimer}
        className={className}
      />
    );
  }

  if (task.spentMinutes <= 0) {
    return <span className={cn('text-muted-foreground', className)}>—</span>;
  }
  return (
    <span className={cn('font-mono whitespace-nowrap tabular-nums', className ?? 'text-label-sm')}>
      {formatMinutes(task.spentMinutes)}
    </span>
  );
}
