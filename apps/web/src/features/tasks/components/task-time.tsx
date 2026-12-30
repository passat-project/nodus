import { Play, Square } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { RunningTimer, TaskDetail } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import { formatMinutes } from '../../../shared/lib/format.js';
import {
  dispatchSmartTimerStart,
  isTimerStartBlockedState,
} from '../../../shared/tasks/timer-start-bridge.js';
import { useActionBarCompact } from '../../../shared/ui/entity-card/action-bar-compact.js';
import { PauseGlyph } from '../../../shared/ui/pause-glyph.js';
import {
  timerElapsedSeconds,
  usePauseTimer,
  useResumeTimer,
  useRunningTimer,
  useStartTimer,
  useStopTimer,
} from '../api/time-api.js';
import { TaskTimeContent } from './time-panel/task-time-content.js';
import { useTaskTimePanel } from './time-panel/task-time-panel-context.js';

/** «ЧЧ:ММ:СС» из секунд табло. */
function formatHms(totalSeconds: number): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(Math.floor(totalSeconds / 3600))}:${pad(Math.floor((totalSeconds % 3600) / 60))}:${pad(totalSeconds % 60)}`;
}

/** Обратный разбор «ЧЧ:ММ:СС» в секунды для синхронного отображения живых минут. */
function parseHmsToSeconds(hms: string): number {
  const parts = hms.split(':').map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return 0;
  return (parts[0] ?? 0) * 3600 + (parts[1] ?? 0) * 60 + (parts[2] ?? 0);
}

/** «ЧЧ:ММ:СС» идущего таймера (#1049): база — серверный `elapsedSeconds` на
 *  момент записи кэша, дальше тикает клиентскими часами раз в секунду и
 *  только для running; на паузе время заморожено. */
export function useElapsed(timer: RunningTimer | null | undefined, dataUpdatedAt = 0): string {
  const running = !!timer && timer.state !== 'paused';
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    // Синхронизируем время сразу при возврате из `<Activity mode="hidden">` без 1-секундного скачка (#1992).
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [running]);
  if (!timer) return '';
  return formatHms(timerElapsedSeconds(timer, dataUpdatedAt, now));
}

/**
 * Таймер в баре действий (модель Битрикс24 «Начать учёт времени», #1049, #1374):
 * медиа-значки `Play` / `PauseGlyph` / `Square` принадлежат ТОЛЬКО таймеру
 * (у кнопок маршрута слева — `Rocket` / `Snowflake` / `ArrowRight`, ноль коллизий).
 * В покое — мягкая капсула `bg-muted/50` с суммой «Ч:ММ» по задаче;
 * при запуске — зелёная плашка с тикающим «ЧЧ:ММ:СС» и сегментом «Стоп»;
 * на паузе — жёлтая плашка, время заморожено.
 */
export function TaskTimerButton({ task }: { task: TaskDetail }) {
  const compact = useActionBarCompact();
  const { data: timer, dataUpdatedAt } = useRunningTimer();
  const start = useStartTimer(task.id);
  const pause = usePauseTimer();
  const resume = useResumeTimer();
  const stop = useStopTimer();
  const activeHere = timer?.task.id === task.id;
  const pausedHere = activeHere && timer?.state === 'paused';
  const runningHere = activeHere && !pausedHere;
  const elapsed = useElapsed(activeHere ? timer : undefined, dataUpdatedAt);
  // Слой тикающих секунд при сворачивании держит последний тик в кроссфейде.
  const lastTick = useRef(elapsed);
  useEffect(() => {
    if (elapsed) lastTick.current = elapsed;
  }, [elapsed]);
  if (!task.access.canLogTime) return null;
  const busy = start.isPending || pause.isPending || resume.isPending || stop.isPending;
  const startBlocked = !activeHere && isTimerStartBlockedState(task.stage?.systemState);
  const spent = formatMinutes(task.spentMinutes);
  const text = activeHere ? elapsed : spent;
  const mainLabel = runningHere
    ? ui.tasks.timer.pause
    : pausedHere
      ? ui.tasks.timer.resume
      : startBlocked
        ? ui.tasks.timer.onlyInWorkHint
        : ui.tasks.timer.start;

  return (
    <span
      data-action-timer=""
      className={cn(
        'inline-flex h-9 shrink-0 items-center rounded-md transition-colors duration-200',
        runningHere && 'bg-success-soft text-success',
        pausedHere && 'bg-warning-soft text-warning',
      )}
    >
      <button
        type="button"
        disabled={startBlocked}
        aria-busy={busy || undefined}
        onClick={() => {
          if (busy || startBlocked) return;
          if (runningHere) pause.mutate();
          else if (pausedHere) resume.mutate();
          else if (
            !dispatchSmartTimerStart({
              id: task.id,
              number: task.number,
              title: task.title,
              stageSystemState: task.stage?.systemState,
            })
          ) {
            start.mutate();
          }
        }}
        title={
          startBlocked
            ? ui.tasks.timer.onlyInWorkHint
            : compact
              ? `${mainLabel}: ${text}`
              : mainLabel
        }
        aria-label={mainLabel}
        className={cn(
          'inline-flex h-full items-center gap-2 border border-transparent text-sm font-medium outline-none transition-[color,background-color,border-color,box-shadow,padding,opacity,filter] duration-200 ease-out focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50',
          compact ? 'w-9 justify-center gap-0 px-0' : activeHere ? 'pr-2 pl-2' : 'px-2.5',
          activeHere
            ? 'rounded-l-md hover:brightness-110'
            : 'rounded-md bg-muted/50 text-muted-foreground hover:bg-accent hover:text-foreground disabled:hover:bg-muted/50 disabled:hover:text-muted-foreground',
        )}
      >
        <span className="relative block size-4 shrink-0">
          <Play
            strokeWidth={1.75}
            className={cn(
              'absolute inset-0 size-4 transition-opacity duration-200',
              runningHere && 'opacity-0',
            )}
          />
          <PauseGlyph
            className={cn(
              'absolute inset-0 size-4 transition-opacity duration-200',
              !runningHere && 'opacity-0',
            )}
          />
        </span>
        {compact ? null : (
          <span
            style={{ width: `${text.length}ch` }}
            className="relative overflow-hidden font-mono text-label-sm whitespace-nowrap tabular-nums transition-[width] duration-300 ease-[cubic-bezier(0.4,0,0.2,1)]"
          >
            <span className={cn('transition-opacity duration-200', activeHere && 'opacity-0')}>
              {spent}
            </span>
            <span
              className={cn(
                'absolute top-0 left-0 transition-opacity duration-200',
                !activeHere && 'opacity-0',
                pausedHere && 'opacity-60',
              )}
            >
              {elapsed || lastTick.current || '00:00:00'}
            </span>
          </span>
        )}
      </button>
      {activeHere ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => stop.mutate()}
          title={ui.tasks.timer.stop}
          aria-label={ui.tasks.timer.stop}
          className={cn(
            'inline-flex h-full items-center rounded-r-md border border-transparent outline-none transition-[filter,opacity] duration-200 hover:brightness-110 focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring/30 disabled:opacity-50',
            compact ? 'w-8 justify-center px-0' : 'pr-2.5 pl-1.5',
          )}
        >
          <Square className="size-3" strokeWidth={1.75} fill="currentColor" />
        </button>
      ) : null}
    </span>
  );
}

/** Полная маска часов и минут без секунд (`0 ч 00 м`, `7 ч 15 м`, #1374): честная точность и удобная ширина кнопки. */
function formatHoursMinutesMask(totalMinutes: number): string {
  const safe = Math.max(0, Math.floor(totalMinutes));
  const h = Math.floor(safe / 60);
  const m = String(safe % 60).padStart(2, '0');
  return `${h} ${ui.tasks.hoursShort} ${m} ${ui.tasks.minutesShort}`;
}

/**
 * Поле «Затрачено»: всегда показывает полную маску `Ч ч ММ м` (`0 ч 00 м` при нуле —
 * честная точность в минутах и удобная широкая зона клика). Если по задаче сейчас
 * открыт (идёт или на паузе) таймер пользователя, его накопленные минуты сразу
 * прибавляются к итогу (#1974). Клик открывает парящую карточку «Учёт времени»
 * с FLIP-анимацией раскрытия из этого поля (#1374).
 */
export function TaskSpentField({ task }: { task: TaskDetail }) {
  const panel = useTaskTimePanel();
  const [fallbackOpen, setFallbackOpen] = useState(false);
  const { data: timer, dataUpdatedAt } = useRunningTimer();
  const activeHere = timer?.task.id === task.id;
  const pausedHere = activeHere && timer?.state === 'paused';
  const elapsed = useElapsed(activeHere ? timer : undefined, dataUpdatedAt);
  const liveAddedMinutes = activeHere && timer ? Math.round(parseHmsToSeconds(elapsed) / 60) : 0;
  const displayedMinutes = task.spentMinutes + liveAddedMinutes;

  const sum = (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 font-mono text-sm whitespace-nowrap tabular-nums',
        activeHere && (pausedHere ? 'text-warning' : 'text-success'),
      )}
    >
      {activeHere ? (
        <span
          aria-hidden
          className={cn(
            'size-1.5 shrink-0 rounded-full',
            pausedHere ? 'bg-warning' : 'timer-rec-dot bg-success',
          )}
        />
      ) : null}
      <span>{formatHoursMinutesMask(displayedMinutes)}</span>
    </span>
  );
  const triggerCls =
    '-mx-2 inline-flex h-8 items-center rounded-md px-2 transition-colors hover:bg-accent';

  if (panel) {
    return (
      <button
        type="button"
        aria-label={ui.tasks.timeTitle}
        aria-expanded={panel.isExternal ? undefined : panel.open}
        onClick={(event) => {
          if (panel.isExternal) {
            panel.openFrom(null);
            return;
          }
          if (panel.open) panel.close();
          else panel.openFrom(event.currentTarget);
        }}
        className={triggerCls}
      >
        {sum}
      </button>
    );
  }

  return (
    <Popover open={fallbackOpen} onOpenChange={setFallbackOpen}>
      <PopoverTrigger asChild aria-label={ui.tasks.timeTitle}>
        <button type="button" className={triggerCls}>
          {sum}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(36rem,calc(100vw-1.5rem))] p-0">
        {fallbackOpen ? <TimeLog task={task} /> : null}
      </PopoverContent>
    </Popover>
  );
}

/** Содержимое «Учёта времени» (форма + таблица + итоги; #1374). */
export function TimeLog({ task, autoFocus = true }: { task: TaskDetail; autoFocus?: boolean }) {
  return <TaskTimeContent task={task} autoFocus={autoFocus} />;
}
