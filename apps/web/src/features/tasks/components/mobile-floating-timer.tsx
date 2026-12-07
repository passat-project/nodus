import { useState } from 'react';
import { ChevronRight, ChevronUp, Play, Square } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { useOpenCard } from '../../../app/shell/use-card-stack.js';
import { useModuleEnabled } from '../../../shared/api/module-available.js';
import { AdaptiveSheet } from '../../../shared/ui/adaptive-sheet.js';
import { PauseGlyph } from '../../../shared/ui/pause-glyph.js';
import { usePauseTimer, useResumeTimer, useRunningTimer, useStopTimer } from '../api/time-api.js';
import { useElapsed } from './task-time.js';

/**
 * Мобильный плавающий таймер учёта времени (#1283):
 * - живёт внизу по центру рабочей области (на одной линии между «Фильтры» и FAB `+`),
 *   под большим пальцем, освобождая верхнюю шапку от тесной десктопной пилюли;
 * - компактная капсула без лишнего номера задачи — только живой индикатор и ЧЧ:ММ:СС;
 * - тап по капсуле открывает удобную нижнюю шторку с крупным циферблатом,
 *   кликабельной карточкой задачи (переход в задачу) и полноразмерными кнопками
 *   «Пауза / Продолжить» и «Остановить» высотой 48px.
 */
export function MobileFloatingTimer() {
  const tasksEnabled = useModuleEnabled('tasks', 'tasks');
  if (!tasksEnabled) return null;
  return <MobileFloatingTimerBody />;
}

/** Внутреннее тело плавающего таймера (вынесено ради условного рендера по фичефлагу). */
function MobileFloatingTimerBody() {
  const { data: timer, dataUpdatedAt } = useRunningTimer();
  const pause = usePauseTimer();
  const resume = useResumeTimer();
  const stop = useStopTimer();
  const openCard = useOpenCard();
  const [sheetOpen, setSheetOpen] = useState(false);
  const elapsed = useElapsed(timer, dataUpdatedAt);

  if (!timer) return null;

  const paused = timer.state === 'paused';
  const busy = pause.isPending || resume.isPending || stop.isPending;

  const handleToggle = () => {
    if (paused) resume.mutate();
    else pause.mutate();
  };

  const handleStop = () => {
    stop.mutate(undefined, {
      onSuccess: () => setSheetOpen(false),
    });
  };

  const handleOpenTask = () => {
    setSheetOpen(false);
    openCard({ kind: 'task', id: timer.task.id });
  };

  return (
    <>
      <button
        type="button"
        data-mobile-floating-timer=""
        data-timer-state={paused ? 'paused' : 'running'}
        aria-label={`${ui.mobile.timer.activeTitle}: ${elapsed}`}
        onClick={() => setSheetOpen(true)}
        className={cn(
          'absolute bottom-3 left-1/2 z-30 inline-flex min-h-11 -translate-x-1/2 items-center gap-2 rounded-full border px-3.5 shadow-sm backdrop-blur-md transition-colors active:scale-[0.98]',
          paused
            ? 'border-warning/40 bg-warning-soft/95 text-warning'
            : 'border-success/40 bg-success-soft/95 text-success',
        )}
      >
        {paused ? (
          <PauseGlyph className="size-3.5 shrink-0" />
        ) : (
          <span aria-hidden className="size-2 shrink-0 animate-pulse rounded-full bg-success" />
        )}
        <span
          className={cn(
            'font-mono text-[15px] leading-none font-semibold whitespace-nowrap tabular-nums',
            paused && 'opacity-80',
          )}
        >
          {elapsed}
        </span>
        <ChevronUp className="size-4 shrink-0 opacity-70" strokeWidth={2} aria-hidden />
      </button>

      <AdaptiveSheet
        open={sheetOpen}
        onOpenChange={setSheetOpen}
        title={ui.mobile.timer.activeTitle}
        footer={
          <div className="flex w-full items-center gap-2.5">
            <button
              type="button"
              disabled={busy}
              onClick={handleToggle}
              className={cn(
                'inline-flex h-12 min-w-0 flex-1 items-center justify-center gap-2 rounded-xl px-4 text-[15px] font-medium transition-colors disabled:opacity-60',
                paused
                  ? 'bg-primary text-primary-foreground active:bg-primary-hover'
                  : 'bg-warning-soft text-warning active:bg-warning-soft/80',
              )}
            >
              {paused ? (
                <Play className="size-4 shrink-0" strokeWidth={2} />
              ) : (
                <PauseGlyph className="size-4 shrink-0" />
              )}
              <span className="truncate">
                {paused ? ui.mobile.timer.resumeShort : ui.mobile.timer.pauseShort}
              </span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={handleStop}
              className="inline-flex h-12 shrink-0 items-center justify-center gap-2 rounded-xl border border-danger/30 bg-danger-soft/70 px-4 text-[15px] font-medium text-danger transition-colors active:bg-danger-soft disabled:opacity-60"
            >
              <Square className="size-4 shrink-0" fill="currentColor" />
              <span>{ui.mobile.timer.stopShort}</span>
            </button>
          </div>
        }
      >
        <div className="flex flex-col gap-4 px-4 pt-2 pb-4">
          <div className="flex flex-col items-center gap-1.5 py-2">
            <span className="font-mono text-4xl font-semibold tracking-tight text-foreground tabular-nums">
              {elapsed}
            </span>
            <span
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium',
                paused ? 'bg-warning-soft text-warning' : 'bg-success-soft text-success',
              )}
            >
              <span
                aria-hidden
                className={cn(
                  'size-1.5 rounded-full',
                  paused ? 'bg-warning' : 'animate-pulse bg-success',
                )}
              />
              {paused ? ui.tasks.timerPaused : ui.mobile.timer.runningBadge}
            </span>
          </div>

          <button
            type="button"
            onClick={handleOpenTask}
            className="flex min-h-14 w-full items-center gap-3 rounded-2xl border border-border bg-muted/40 px-4 py-3 text-left transition-colors active:bg-accent"
          >
            <div className="min-w-0 flex-1">
              <div className="text-xs font-medium text-muted-foreground">
                {ui.mobile.timer.openTask} · #{timer.task.number}
              </div>
              <div className="mt-0.5 line-clamp-2 text-[15px] leading-snug font-medium text-foreground">
                {timer.task.title}
              </div>
            </div>
            <ChevronRight className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
          </button>
        </div>
      </AdaptiveSheet>
    </>
  );
}
