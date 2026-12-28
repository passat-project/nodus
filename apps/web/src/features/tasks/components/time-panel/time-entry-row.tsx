import { Pencil, Play, Timer, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { RunningTimer, TimeEntry, TimeEntryUpdateBody } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';
import { toast } from 'sonner';

import { formatDuration } from '../../../../shared/lib/minutes.js';
import {
  formatClockHms,
  openEntryElapsedSeconds,
  useLiveElapsedSeconds,
} from '../../../../shared/tasks/task-timer-live.js';
import {
  createTimeEntryDraft,
  TimeEntryFields,
  timeEntryBody,
  timeEntryError,
  timeEntryErrorMessage,
  type TimeEntryDraft,
} from '../../../../shared/tasks/time-entry-fields.js';
import { PauseGlyph } from '../../../../shared/ui/pause-glyph.js';
import { PersonAvatar } from '../../../../shared/ui/person-avatar.js';
import { UserDeactivatedBadge } from '../../../../shared/ui/user-deactivated-badge.js';
import { formatWorkDateFull } from './time-history-view.js';

/** Открытая запись таймера стоит на паузе? (#1049, #1974) */
function isEntryPaused(entry: TimeEntry, timer: RunningTimer | null | undefined): boolean {
  if (timer?.entryId === entry.id) return timer.state === 'paused';
  return entry.pausedAt != null;
}

/**
 * Строка таблицы трудозатрат (#1374):
 * - Основная линия (`items-center`): Дата (`ДД.ММ.ГГГГ`) → Время (в 1 строку) →
 *   Сотрудник (аватар, ФИО, значок таймера, метка `изм.` с переходом во вкладку истории) → действия.
 * - Комментарий (если есть) идёт ниже на ВСЮ ширину таблицы от левого края столбца «Дата».
 * - Инлайн-редактирование записи прямо в строке с календарём поверх (`DateTimePicker`).
 */
export function TimeEntryRow({
  entry,
  timer,
  timerUpdatedAt = 0,
  canModify,
  isUpdating,
  isDeleting,
  onUpdate,
  onDelete,
  onOpenHistory,
}: {
  entry: TimeEntry;
  timer: RunningTimer | null | undefined;
  timerUpdatedAt?: number;
  /** Сотрудник — автор записи или админ (`task.manage_any`). */
  canModify: boolean;
  isUpdating: boolean;
  isDeleting: boolean;
  onUpdate: (entryId: string, body: TimeEntryUpdateBody, onSuccess: () => void) => void;
  onDelete: (entryId: string) => void;
  /** Открывает вкладку «История изменений», отфильтрованную по этой записи. */
  onOpenHistory?: (entryId: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<TimeEntryDraft>(() =>
    createTimeEntryDraft({ minutes: entry.minutes, date: entry.date, comment: entry.comment }),
  );
  const [submitAttempted, setSubmitAttempted] = useState(false);

  const isLiveTimer = entry.method === 'timer' && entry.endedAt === null;
  const isOwnLiveTimer = isLiveTimer && timer?.entryId === entry.id;
  const ownElapsedSec = useLiveElapsedSeconds(isOwnLiveTimer ? timer : null, timerUpdatedAt);
  const livePaused = isLiveTimer && isEntryPaused(entry, timer);
  const liveDurationText = (() => {
    if (!isLiveTimer) {
      return formatDuration(entry.minutes, ui.tasks.hoursShort, ui.tasks.minutesShort);
    }
    if (isOwnLiveTimer) {
      return formatClockHms(ownElapsedSec);
    }
    return formatClockHms(openEntryElapsedSeconds(entry, Date.now()));
  })();

  function openEdit() {
    setDraft(
      createTimeEntryDraft({ minutes: entry.minutes, date: entry.date, comment: entry.comment }),
    );
    setSubmitAttempted(false);
    setEditing(true);
  }

  function handleSave(event: FormEvent) {
    event.preventDefault();
    const parsed = timeEntryBody(draft);
    if (!parsed) {
      setSubmitAttempted(true);
      toast.error(timeEntryErrorMessage(draft) ?? ui.tasks.timeInvalidHoursMinutes);
      return;
    }
    onUpdate(
      entry.id,
      {
        minutes: parsed.minutes,
        date: parsed.date,
        comment: draft.comment.trim() ? draft.comment.trim() : null,
      },
      () => {
        setEditing(false);
        setSubmitAttempted(false);
      },
    );
  }

  if (editing) {
    const errKind = timeEntryError(draft);
    const err =
      submitAttempted || errKind === 'limit' || errKind === 'future' || errKind === 'comment'
        ? timeEntryErrorMessage(draft)
        : null;
    return (
      <form onSubmit={handleSave} className="bg-muted/30 px-3 py-2.5 @min-[480px]:px-5">
        <TimeEntryFields
          value={draft}
          onChange={(next) => {
            setDraft(next);
            if (submitAttempted) setSubmitAttempted(false);
          }}
          disabled={isUpdating}
          autoFocus
          error={err}
          layout="inline"
          action={
            <div className="flex shrink-0 items-center gap-1">
              <Button type="submit" size="sm" disabled={isUpdating}>
                {ui.common.save}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={isUpdating}
                onClick={() => setEditing(false)}
              >
                {ui.common.cancel}
              </Button>
            </div>
          }
        />
      </form>
    );
  }

  return (
    <div className="group/entry px-3 py-2.5 transition-colors hover:bg-accent/35 @min-[480px]:px-5">
      {/* Адаптивная сетка строки:
          - узкая панель (< 500px): строка 1 = Дата + Время + Действия, строка 2 = Сотрудник + таймер + изм. (ноль перекрытий);
          - широкая панель (≥ 500px): все 4 столбца строго на одной оси `items-center` (Δx = 0px с шапкой). */}
      <div className="grid min-h-7 grid-cols-[5.25rem_minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-1 @min-[500px]:grid-cols-[5.25rem_4.75rem_minmax(0,1fr)_3.25rem] @min-[500px]:gap-x-4">
        <span className="font-mono text-label-sm whitespace-nowrap text-muted-foreground tabular-nums">
          {formatWorkDateFull(entry.date)}
        </span>
        <span
          className={cn(
            'font-mono text-label-sm font-semibold whitespace-nowrap tabular-nums',
            isLiveTimer && (livePaused ? 'text-warning' : 'text-success'),
          )}
        >
          {liveDurationText}
        </span>
        <div className="col-span-3 row-start-2 flex min-w-0 items-center gap-1.5 @min-[500px]:col-span-1 @min-[500px]:col-start-3 @min-[500px]:row-start-1">
          <PersonAvatar
            name={entry.user.displayName}
            avatarUrl={entry.user.avatarUrl}
            className="size-5 shrink-0"
          />
          <span
            className="min-w-0 truncate text-sm font-medium text-foreground"
            title={entry.user.displayName}
          >
            {entry.user.displayName}
          </span>
          <UserDeactivatedBadge user={entry.user} />
          {entry.method === 'timer' ? (
            <span
              className="inline-flex shrink-0 items-center text-muted-foreground"
              title={ui.tasks.timeByTimer}
              aria-label={ui.tasks.timeByTimer}
            >
              <Timer className="size-[0.8rem]" strokeWidth={1.75} />
            </span>
          ) : null}
          {entry.edited ? (
            onOpenHistory ? (
              <button
                type="button"
                onClick={() => onOpenHistory(entry.id)}
                title={ui.tasks.timeEditedHint}
                className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] leading-none font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                {ui.tasks.timeEditedBadge}
              </button>
            ) : (
              <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] leading-none font-medium text-muted-foreground">
                {ui.tasks.timeEditedBadge}
              </span>
            )
          ) : null}
        </div>

        {/* Слот действий: на узкой панели — в 1-й строке справа, на широкой — 4-й столбец фиксированной ширины. */}
        <div className="col-start-3 row-start-1 flex items-center justify-end gap-0.5 @min-[500px]:col-start-4">
          {isLiveTimer ? (
            isEntryPaused(entry, timer) ? (
              <span
                role="img"
                aria-label={ui.tasks.timer.paused}
                title={ui.tasks.timer.paused}
                className="flex size-6 items-center justify-center text-warning"
              >
                <PauseGlyph className="size-[0.8rem]" />
              </span>
            ) : (
              <span
                role="img"
                aria-label={ui.tasks.timerRunning}
                title={ui.tasks.timerRunning}
                className="flex size-6 items-center justify-center text-success"
              >
                <Play className="size-[0.8rem]" strokeWidth={1.75} />
              </span>
            )
          ) : canModify ? (
            <div className="flex items-center gap-0.5 opacity-0 transition-opacity group-hover/entry:opacity-100 focus-within:opacity-100">
              <button
                type="button"
                onClick={openEdit}
                aria-label={ui.tasks.timeEdit}
                title={ui.tasks.timeEdit}
                className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                <Pencil className="size-[0.8rem]" strokeWidth={1.75} />
              </button>
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => onDelete(entry.id)}
                aria-label={ui.tasks.timeDelete}
                title={ui.tasks.timeDelete}
                className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-danger disabled:opacity-40"
              >
                <Trash2 className="size-[0.8rem]" strokeWidth={1.75} />
              </button>
            </div>
          ) : null}
        </div>
      </div>

      {/* Комментарий — на ВСЮ ширину таблицы, начиная с левого края столбца «Дата». */}
      {entry.comment ? (
        <p className="mt-1 text-xs leading-relaxed break-words text-muted-foreground">
          {entry.comment}
        </p>
      ) : null}
    </div>
  );
}
