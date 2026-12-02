import { Play, Square } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { useOpenCard } from '../../../app/shell/use-card-stack.js';
import { PauseGlyph } from '../../../shared/ui/pause-glyph.js';
import { usePauseTimer, useResumeTimer, useRunningTimer, useStopTimer } from '../api/time-api.js';
import { useElapsed } from './task-time.js';

/** Идущий таймер в топбаре (#311, модель Битрикс24 «таймер в шапке»):
 *  виден из любого раздела — №задачи и ЧЧ:ММ:СС; клик по номеру/времени —
 *  карточка задачи. Состояния (#1049): тикает — зелёная плашка, кнопки
 *  «Приостановить» и «Остановить»; на паузе — жёлтая плашка, время
 *  заморожено и притушено, кнопки «Продолжить» и «Остановить». Плашка
 *  НИКОГДА не пропадает на паузе — только остановкой или с отсутствием
 *  таймера: инженер видит, что рабочий день ещё не закрыт записью. */
export function RunningTimerChip() {
  const { data: timer, dataUpdatedAt } = useRunningTimer();
  const pause = usePauseTimer();
  const resume = useResumeTimer();
  const stop = useStopTimer();
  const openCard = useOpenCard();
  const elapsed = useElapsed(timer, dataUpdatedAt);
  if (!timer) return null;

  const paused = timer.state === 'paused';
  const busy = pause.isPending || resume.isPending || stop.isPending;
  const toggle = paused ? resume : pause;
  const toggleLabel = paused ? ui.tasks.timer.resume : ui.tasks.timer.pause;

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
        title={`${ui.tasks.timeTitle}: ${timer.task.title}`}
        className="flex h-full items-center gap-2 rounded-l-md pr-1 pl-2.5 transition-[filter] hover:brightness-110"
      >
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
