import { Play, Square } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { useOpenCard } from '../../../app/shell/use-card-stack.js';
import { formatMinutes } from '../../../shared/lib/format.js';
import {
  formatClockHms,
  timerTodayTotalSeconds,
  useLiveElapsedSeconds,
} from '../../../shared/tasks/task-timer-live.js';
import { PauseGlyph } from '../../../shared/ui/pause-glyph.js';
import { usePauseTimer, useResumeTimer, useRunningTimer, useStopTimer } from '../api/time-api.js';

/** Идущий таймер в топбаре (#311, #1049, #1974, модель Битрикс24 «таймер в шапке»):
 *  виден из любого раздела — живая REC-точка, №задачи, ЧЧ:ММ:СС и общий итог
 *  «Сегодня Ч:ММ» (закрытые записи дня + текущий таймер); клик по номеру/времени —
 *  карточка задачи. На паузе плашка янтарная, время заморожено и притушено. */
export function RunningTimerChip() {
  const { data: timer, dataUpdatedAt } = useRunningTimer();
  const pause = usePauseTimer();
  const resume = useResumeTimer();
  const stop = useStopTimer();
  const openCard = useOpenCard();
  const elapsedSec = useLiveElapsedSeconds(timer, dataUpdatedAt);
  if (!timer) return null;

  const paused = timer.state === 'paused';
  const busy = pause.isPending || resume.isPending || stop.isPending;
  const toggle = paused ? resume : pause;
  const toggleLabel = paused ? ui.tasks.timer.resume : ui.tasks.timer.pause;
  const elapsed = formatClockHms(elapsedSec);
  const hasToday = typeof timer.todayClosedMinutes === 'number';
  const todayMinutes = hasToday
    ? Math.floor(
        timerTodayTotalSeconds({ ...timer, elapsedSeconds: elapsedSec, state: 'paused' }, 0, 0) /
          60,
      )
    : null;
  const todayLabel = todayMinutes !== null ? formatMinutes(todayMinutes) : null;
  const titleParts = [`${ui.tasks.timeTitle}: ${timer.task.title}`];
  if (todayLabel !== null) {
    titleParts.push(`${ui.tasks.timer.todayTotal}: ${todayLabel}`);
  }

  return (
    <span
      data-timer-state={paused ? 'paused' : 'running'}
      className={cn(
        'flex h-8 shrink-0 items-center rounded-md transition-colors duration-200',
        paused ? 'bg-warning-soft text-warning' : 'bg-success-soft text-success',
      )}
    >
      <button
        type="button"
        onClick={() => openCard({ kind: 'task', id: timer.task.id })}
        title={titleParts.join(' · ')}
        className="flex h-full items-center gap-2 rounded-l-md pr-1.5 pl-2.5 transition-[filter] hover:brightness-110"
      >
        <span
          aria-hidden
          className={cn(
            'size-1.5 shrink-0 rounded-full',
            paused ? 'bg-warning' : 'timer-rec-dot bg-success',
          )}
        />
        <span className="font-mono text-label-sm tabular-nums">№{timer.task.number}</span>
        <span
          className={cn(
            'font-mono text-label-sm tabular-nums transition-opacity duration-200',
            // На паузе время заморожено — притушено, читается «стоит».
            paused && 'opacity-60',
          )}
        >
          {elapsed}
        </span>
        {todayLabel !== null ? (
          <span
            data-timer-today=""
            title={`${ui.tasks.timer.todayTotalHint}: ${todayLabel}`}
            className="hidden items-center gap-1 border-l border-current/20 pl-2 font-mono text-label-xs whitespace-nowrap opacity-80 tabular-nums lg:inline-flex"
          >
            <span className="font-sans text-[11px] opacity-85">{ui.tasks.timer.todayShort}</span>
            <span>{todayLabel}</span>
          </span>
        ) : null}
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={() => toggle.mutate()}
        aria-label={toggleLabel}
        title={toggleLabel}
        className="flex h-full items-center pr-1 pl-1 transition-[filter] hover:brightness-110 disabled:opacity-50"
      >
        {paused ? (
          <Play className="size-3.5" strokeWidth={1.75} />
        ) : (
          <PauseGlyph className="size-3.5" />
        )}
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={() => stop.mutate()}
        aria-label={ui.tasks.timer.stop}
        title={ui.tasks.timer.stop}
        className="flex h-full items-center rounded-r-md pr-2 pl-1 transition-[filter] hover:brightness-110 disabled:opacity-50"
      >
        <Square className="size-3" strokeWidth={1.75} fill="currentColor" />
      </button>
    </span>
  );
}
