import { useState } from 'react';
import { Play, Plus, Square, Trash2 } from 'lucide-react';
import { ui, type TaskDetail } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';
import { toast } from 'sonner';

import { useAuthStore } from '../../../shared/auth-store.js';
import { formatDate } from '../../../shared/lib/format.js';
import { formatDuration } from '../../../shared/lib/minutes.js';
import {
  EMPTY_TIME_ENTRY,
  TimeEntryFields,
  timeEntryBody,
  timeEntryErrorMessage,
  timeEntryHasInput,
  type TimeEntryDraft,
} from '../../../shared/tasks/time-entry-fields.js';
import { formatClockHms, openEntryElapsedSeconds } from '../../../shared/tasks/task-timer-live.js';
import {
  dispatchSmartTimerStart,
  isTimerStartBlockedState,
} from '../../../shared/tasks/timer-start-bridge.js';
import { AdaptiveSheet } from '../../../shared/ui/adaptive-sheet.js';
import { PauseGlyph } from '../../../shared/ui/pause-glyph.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import {
  useAddTimeEntry,
  useDeleteTimeEntry,
  usePauseTimer,
  useResumeTimer,
  useRunningTimer,
  useStartTimer,
  useStopTimer,
  useTimeEntries,
} from '../api/time-api.js';
import { useElapsed } from './task-time.js';

const duration = (minutes: number) =>
  formatDuration(minutes, ui.tasks.hoursShort, ui.tasks.minutesShort);

/** Вкладка «Таймер» телефона (#1283): итог сверху, записи списком, ввод — нижним листом. */
export function MobileTaskTimer({ task }: { task: TaskDetail }) {
  const meId = useAuthStore((s) => s.user?.id);
  const { data: timer, dataUpdatedAt } = useRunningTimer();
  const start = useStartTimer(task.id);
  const pause = usePauseTimer();
  const resume = useResumeTimer();
  const stop = useStopTimer();
  const entriesQuery = useTimeEntries(task.id);
  const add = useAddTimeEntry(task.id);
  const remove = useDeleteTimeEntry(task.id);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState<TimeEntryDraft>(EMPTY_TIME_ENTRY);
  const here = timer?.task.id === task.id;
  const paused = here && timer?.state === 'paused';
  const running = here && !paused;
  const elapsed = useElapsed(here ? timer : undefined, dataUpdatedAt);
  const startBlocked = !here && isTimerStartBlockedState(task.stage?.systemState);
  const busy = start.isPending || pause.isPending || resume.isPending || stop.isPending;
  const label = running
    ? ui.tasks.timer.pause
    : paused
      ? ui.tasks.timer.resume
      : startBlocked
        ? ui.tasks.timer.onlyInWorkHint
        : ui.tasks.timer.start;
  const entries = entriesQuery.data?.pages.flatMap((page) => page.items) ?? [];
  const canLog = task.access.canLogTime;

  function submit() {
    const body = timeEntryBody(draft);
    if (!body) {
      toast.error(timeEntryErrorMessage(draft) ?? ui.tasks.minutesInvalid);
      return;
    }
    add.mutate(body, {
      onSuccess: () => {
        setDraft(EMPTY_TIME_ENTRY);
        setAdding(false);
      },
    });
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-card">
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-5 pb-4">
        <div className="flex flex-col items-center gap-1 pb-6">
          <span className="font-mono text-4xl font-semibold tracking-tight tabular-nums sm:text-5xl">
            {here ? elapsed : duration(task.spentMinutes)}
          </span>
          <span className="text-sm text-muted-foreground">
            {here ? (paused ? ui.tasks.timerPaused : ui.tasks.timeTitle) : ui.tasks.spent}
          </span>
        </div>
        {entries.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{ui.tasks.timeEmpty}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {entries.map((e) => {
              const live = e.method === 'timer' && e.endedAt === null;
              const livePaused = live && (timer?.entryId === e.id ? paused : e.pausedAt != null);
              return (
                <li
                  key={e.id}
                  className="flex items-center gap-3 rounded-2xl border border-border/70 bg-muted/35 px-3 py-2.5"
                >
                  <PersonAvatar
                    name={e.user.displayName}
                    avatarUrl={e.user.avatarUrl}
                    decorative
                    className="size-9 shrink-0"
                  />
                  <span className="min-w-0 flex-1">
                    <span
                      className={cn(
                        'block font-mono text-[15px] font-semibold whitespace-nowrap tabular-nums',
                        live && (livePaused ? 'text-warning' : 'text-success'),
                      )}
                    >
                      {live
                        ? timer?.entryId === e.id
                          ? elapsed
                          : formatClockHms(openEntryElapsedSeconds(e, Date.now()))
                        : duration(e.minutes)}
                    </span>
                    <span className="block text-xs break-words text-muted-foreground">
                      {[
                        formatDate(e.date),
                        e.comment ?? (e.method === 'timer' ? ui.tasks.timeByTimer : ''),
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                  {live ? (
                    <span
                      className={cn(
                        'inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium whitespace-nowrap',
                        livePaused
                          ? 'bg-warning-soft text-warning'
                          : 'bg-success-soft text-success',
                      )}
                    >
                      <span
                        aria-hidden
                        className={cn(
                          'size-1.5 rounded-full',
                          livePaused ? 'bg-warning' : 'animate-pulse bg-success',
                        )}
                      />
                      {livePaused ? ui.mobile.timer.pausedBadge : ui.mobile.timer.runningBadge}
                    </span>
                  ) : e.user.id === meId ? (
                    <button
                      type="button"
                      disabled={remove.isPending}
                      aria-label={ui.tasks.timeDelete}
                      onClick={() => remove.mutate(e.id)}
                      className="grid size-11 shrink-0 place-items-center rounded-xl text-muted-foreground active:bg-accent disabled:opacity-40"
                    >
                      <Trash2 className="size-5" strokeWidth={1.75} />
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
        {entriesQuery.hasNextPage ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="mt-3 w-full text-muted-foreground"
            disabled={entriesQuery.isFetchingNextPage}
            onClick={() => void entriesQuery.fetchNextPage()}
          >
            {ui.tasks.timeShowMore}
          </Button>
        ) : null}
      </div>
      {canLog ? (
        <div className="flex min-h-16 shrink-0 items-center gap-2 border-t border-border bg-card px-3 py-2.5">
          <button
            type="button"
            aria-label={ui.tasks.timeAdd}
            onClick={() => setAdding(true)}
            className="inline-flex size-11 shrink-0 items-center justify-center rounded-xl border border-border bg-card text-foreground transition-colors active:bg-accent"
          >
            <Plus className="size-5" strokeWidth={1.75} />
          </button>
          <button
            type="button"
            disabled={busy || startBlocked}
            title={startBlocked ? ui.tasks.timer.onlyInWorkHint : undefined}
            onClick={() => {
              if (busy || startBlocked) return;
              if (running) pause.mutate();
              else if (paused) resume.mutate();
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
            className={cn(
              'inline-flex h-11 min-w-0 flex-1 items-center justify-center gap-2 rounded-xl px-3.5 text-sm font-medium transition-colors disabled:opacity-60',
              running
                ? 'bg-warning-soft text-warning active:bg-warning-soft/80'
                : 'bg-primary text-primary-foreground active:bg-primary-hover',
            )}
          >
            {running ? (
              <PauseGlyph className="size-4 shrink-0" />
            ) : (
              <Play className="size-4 shrink-0" strokeWidth={1.75} />
            )}
            <span className="truncate whitespace-nowrap">{label}</span>
          </button>
          {here ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => stop.mutate()}
              aria-label={ui.tasks.timer.stop}
              className="inline-flex size-11 shrink-0 items-center justify-center rounded-xl border border-border bg-card text-foreground transition-colors active:bg-accent disabled:opacity-60"
            >
              <Square className="size-4" fill="currentColor" />
            </button>
          ) : null}
        </div>
      ) : null}
      <AdaptiveSheet
        open={adding}
        onOpenChange={setAdding}
        title={ui.tasks.timeAdd}
        footer={
          <Button
            className="w-full"
            disabled={
              !timeEntryHasInput(draft) || Boolean(timeEntryErrorMessage(draft)) || add.isPending
            }
            onClick={submit}
          >
            {ui.tasks.timeAdd}
          </Button>
        }
      >
        <div className="p-4">
          <TimeEntryFields value={draft} onChange={setDraft} error={timeEntryErrorMessage(draft)} />
        </div>
      </AdaptiveSheet>
    </div>
  );
}
